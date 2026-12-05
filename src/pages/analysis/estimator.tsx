import React, { useEffect, useMemo, useRef, useState } from 'react';
import { onNewSystemMessage } from '@/auth/NewDerivAuth';
import { ALL_SYMBOLS, PIP_SIZES, SYMBOL_LABELS } from '@/components/makoti-widget/makoti-ws';

type Tick = { p: number; t: number; quote: string };
type SymbolTicks = Record<string, Tick[]>;
const WINDOW = 50;
const GROUP_STORAGE = 'analysis_estimator_group_a';

const lastDigit = (quote: string | number, symbol: string) => {
    const precision = PIP_SIZES[symbol];
    const normalized = Number.isFinite(Number(quote)) && precision !== undefined ? Number(quote).toFixed(precision) : String(quote);
    const found = normalized.match(/\d/g);
    return found?.length ? Number(found[found.length - 1]) : 0;
};

const formatDigits = (digits: number[]) => digits.slice().sort((a, b) => a - b).join(', ');

const readGroup = () => {
    try {
        const value = JSON.parse(localStorage.getItem(GROUP_STORAGE) || '[0,1,2,3,4]');
        if (Array.isArray(value)) {
            const valid = [...new Set(value.map(Number).filter(n => Number.isInteger(n) && n >= 0 && n <= 9))];
            return valid.length > 0 && valid.length < 10 ? valid : [0, 1, 2, 3, 4];
        }
    } catch {}
    return [0, 1, 2, 3, 4];
};

const getMetrics = (ticks: Tick[], symbol: string) => {
    const windowTicks = ticks.slice(-WINDOW);
    const digits = windowTicks.map(tick => lastDigit(tick.quote, symbol));
    const previous = digits.slice(0, Math.floor(digits.length / 2));
    const recent = digits.slice(Math.floor(digits.length / 2));
    return Array.from({ length: 10 }, (_, digit) => {
        const positions = digits.flatMap((value, index) => (value === digit ? [index] : []));
        const recentCount = recent.filter(value => value === digit).length;
        const previousCount = previous.filter(value => value === digit).length;
        const timedGaps: number[] = [];
        for (let i = 1; i < positions.length; i++) {
            const gap = windowTicks[positions[i]].t - windowTicks[positions[i - 1]].t;
            if (gap > 0) timedGaps.push(gap);
        }
        return {
            digit,
            count: positions.length,
            pct: digits.length ? (positions.length / digits.length) * 100 : 0,
            delta: (recentCount / Math.max(1, recent.length)) * 100 - (previousCount / Math.max(1, previous.length)) * 100,
            speed: recent.length ? (recentCount / recent.length) * 10 : 0,
            gapTicks: positions.length > 1 ? (positions[positions.length - 1] - positions[0]) / (positions.length - 1) : null,
            gapSeconds: timedGaps.length ? timedGaps.reduce((sum, value) => sum + value, 0) / timedGaps.length : null,
            age: positions.length ? digits.length - 1 - positions[positions.length - 1] : null,
        };
    });
};

const Estimator = ({ symbol, ticks, onRefresh, onSelectSymbol }: { symbol: string; ticks: Tick[]; onRefresh: () => void; onSelectSymbol: (symbol: string) => void }) => {
    const [groupA, setGroupA] = useState<number[]>(readGroup);
    const [target, setTarget] = useState<'A' | 'B' | 'either'>('either');
    const [minimum, setMinimum] = useState(30);
    const [refreshKey, setRefreshKey] = useState(0);
    const [allTicks, setAllTicks] = useState<SymbolTicks>({});
    const [status, setStatus] = useState('Connecting to tick feed…');
    const [busy, setBusy] = useState(true);
    const streamRef = useRef<SymbolTicks>({});

    useEffect(() => {
        localStorage.setItem(GROUP_STORAGE, JSON.stringify(groupA));
    }, [groupA]);

    useEffect(() => {
        let stopped = false;
        let timer: ReturnType<typeof setInterval> | undefined;
        let started = false;
        const subscriptions = new Set<string>();
        const requestSymbols = new Map<number, string>();
        const streamSymbols = new Map<number, string>();
        const seeded = new Set<string>();
        const overlap = new Map<string, string>();
        const reqBase = Date.now() * 100;
        const publish = (next: SymbolTicks) => {
            streamRef.current = next;
            setAllTicks(next);
        };
        const unsubscribe = onNewSystemMessage((event: any) => {
            let data: any;
            try { data = JSON.parse(event.data); } catch { return; }
            const requestId = Number(data?.echo_req?.req_id);
            if (data?.error) {
                if (requestSymbols.has(requestId)) {
                    const sym = requestSymbols.get(requestId)!;
                    if (data.error.code === 'AlreadySubscribed') {
                        setStatus(`Sharing existing streams · ${SYMBOL_LABELS[sym] || sym}`);
                    }
                    requestSymbols.delete(requestId);
                }
                return;
            }
            if (data?.msg_type === 'history' && requestSymbols.has(requestId)) {
                const sym = requestSymbols.get(requestId)!;
                requestSymbols.delete(requestId);
                if (streamSymbols.get(requestId) === sym && data.subscription?.id) subscriptions.add(data.subscription.id);
                const prices = data.history?.prices;
                const times = data.history?.times;
                if (Array.isArray(prices)) {
                    const offset = Math.max(0, prices.length - WINDOW);
                    const history = prices.slice(-WINDOW).map((price: any, index: number) => ({
                        p: Number(price),
                        t: Number(times?.[offset + index]) || 0,
                        quote: String(price),
                    }));
                    const last = history[history.length - 1];
                    overlap.set(sym, last ? `${last.t}|${last.quote}` : '');
                    seeded.add(sym);
                    publish({ ...streamRef.current, [sym]: history });
                    if (seeded.size === ALL_SYMBOLS.length) {
                        setBusy(false);
                        setStatus('All volatility feeds ready');
                    } else {
                        setStatus(`Loading volatility feeds · ${seeded.size}/${ALL_SYMBOLS.length}`);
                    }
                }
            }
            if (data?.msg_type === 'tick' && data.tick?.symbol && ALL_SYMBOLS.includes(data.tick.symbol)) {
                const sym = data.tick.symbol;
                const quote = String(data.tick.quote);
                const epoch = Number(data.tick.epoch) || Math.floor(Date.now() / 1000);
                const key = `${epoch}|${quote}`;
                if (!seeded.has(sym)) return;
                if (overlap.get(sym) === key) { overlap.delete(sym); return; }
                const current = streamRef.current[sym] || [];
                if (current[current.length - 1] && `${current[current.length - 1].t}|${current[current.length - 1].quote}` === key) return;
                const next = [...current, { p: Number(data.tick.quote), t: epoch, quote }].slice(-WINDOW);
                publish({ ...streamRef.current, [sym]: next });
                if (data.subscription?.id && streamSymbols.get(requestId) === sym) subscriptions.add(data.subscription.id);
            }
        });
        const start = () => {
            if (stopped || started) return;
            const ws = window._newSystemWS;
            if (!ws || ws.readyState !== WebSocket.OPEN) return;
            started = true;
            setBusy(true);
            setStatus('Loading 50 ticks for each volatility…');
            ALL_SYMBOLS.forEach((sym, index) => {
                const historyId = reqBase + index;
                const streamId = reqBase + 100 + index;
                requestSymbols.set(historyId, sym);
                requestSymbols.set(streamId, sym);
                streamSymbols.set(streamId, sym);
                ws.send(JSON.stringify({ ticks_history: sym, style: 'ticks', count: WINDOW, end: 'latest', req_id: historyId }));
                ws.send(JSON.stringify({ ticks_history: sym, style: 'ticks', count: 1, end: 'latest', subscribe: 1, req_id: streamId }));
            });
        };
        start();
        if (!started) timer = setInterval(start, 500);
        return () => {
            stopped = true;
            if (timer) clearInterval(timer);
            unsubscribe();
            const ws = window._newSystemWS;
            if (ws?.readyState === WebSocket.OPEN) subscriptions.forEach(id => {
                try { ws.send(JSON.stringify({ forget: id })); } catch {}
            });
        };
    }, [refreshKey]);

    const metricsBySymbol = useMemo(() => Object.fromEntries(
        ALL_SYMBOLS.map(sym => [sym, getMetrics(allTicks[sym] || [], sym)])
    ) as Record<string, ReturnType<typeof getMetrics>>, [allTicks]);
    const metrics = (allTicks[symbol]?.length ? metricsBySymbol[symbol] : getMetrics(ticks, symbol));
    const complement = Array.from({ length: 10 }, (_, i) => i).filter(d => !groupA.includes(d));
    const groupSummary = (source: typeof metrics) => {
        const aCount = source.filter(item => groupA.includes(item.digit)).reduce((sum, item) => sum + item.count, 0);
        const bCount = source.filter(item => complement.includes(item.digit)).reduce((sum, item) => sum + item.count, 0);
        const total = aCount + bCount || 1;
        return { aCount, bCount, aPct: (aCount / total) * 100, bPct: (bCount / total) * 100 };
    };
    const suggestions = useMemo(() => ALL_SYMBOLS.map(sym => {
        const summary = groupSummary(metricsBySymbol[sym]);
        const rate = target === 'A' ? summary.aPct : target === 'B' ? summary.bPct : Math.max(summary.aPct, summary.bPct);
        const chosen = target === 'A' ? 'A' : target === 'B' ? 'B' : summary.aPct >= summary.bPct ? 'A' : 'B';
        return { sym, rate, chosen, ready: (allTicks[sym] || []).length >= WINDOW && rate >= minimum };
    }).sort((a, b) => b.rate - a.rate), [metricsBySymbol, target, minimum, allTicks, groupA]);
    const current = groupSummary(metrics);
    const leading = current.aPct >= current.bPct ? 'A' : 'B';
    const bestSuggestion = suggestions.find(item => item.ready);
    const latestDigits = (allTicks[symbol] || ticks).slice(-12).map(t => lastDigit(t.quote, symbol));

    const toggleDigit = (digit: number) => setGroupA(previous => {
        const next = previous.includes(digit) ? previous.filter(value => value !== digit) : [...previous, digit];
        return next.length === 0 || next.length === 10 ? previous : next.sort((a, b) => a - b);
    });

    return <div className='estimator'>
        <div className='estimator__topline'>
            <div><span className='estimator__eyebrow'>LIVE DIGIT INTELLIGENCE</span><h2>Estimator <span>· {SYMBOL_LABELS[symbol] || symbol}</span></h2></div>
            <div className={`estimator__connection ${busy ? 'is-loading' : 'is-live'}`}><i />{status}</div>
        </div>
        <div className='estimator__summary-grid'>
            <article className='estimator__summary estimator__summary--accent'><span>Window</span><strong>{(allTicks[symbol] || ticks).length}<small> / 50 ticks</small></strong><small>Live-updating snapshot</small></article>
            <article className='estimator__summary'><span>Leading group</span><strong>{leading === 'A' ? 'Group A' : 'Group B'}</strong><small>{Math.max(current.aPct, current.bPct).toFixed(1)}% observed frequency</small></article>
            <article className='estimator__summary'><span>Most frequent digit</span><strong>{metrics.slice().sort((a, b) => b.pct - a.pct)[0]?.digit ?? '—'}</strong><small>{(metrics.slice().sort((a, b) => b.pct - a.pct)[0]?.pct ?? 0).toFixed(1)}% of window</small></article>
            <article className='estimator__summary'><span>Cross-market helper</span><strong>{bestSuggestion ? (SYMBOL_LABELS[bestSuggestion.sym] || bestSuggestion.sym) : 'No match'}</strong><small>{bestSuggestion ? `Group ${bestSuggestion.chosen} · ${bestSuggestion.rate.toFixed(1)}%` : `No market meets ${minimum}% threshold`}</small></article>
        </div>
        <div className='estimator__grid'>
            <section className='estimator__panel estimator__digits-panel'>
                <header className='estimator__panel-head'><div><h3>Digit behaviour</h3><p>Live share, shift, pace and recurrence in the current 50-tick window.</p></div><button type='button' onClick={() => { onRefresh(); setRefreshKey(value => value + 1); }}>Refresh feeds</button></header>
                <div className='estimator__digit-list'>
                    {metrics.map(item => <div className='estimator__digit-row' key={item.digit}>
                        <b className='estimator__digit'>{item.digit}</b>
                        <div className='estimator__digit-main'><div className='estimator__digit-line'><strong>{item.pct.toFixed(1)}%</strong><span>{item.count}/{(allTicks[symbol] || ticks).length} ticks</span><em className={item.delta >= 0 ? 'positive' : 'negative'}>{item.delta >= 0 ? '+' : ''}{item.delta.toFixed(1)} pp</em></div><div className='estimator__track'><i style={{ width: `${Math.min(100, item.pct)}%` }} /></div></div>
                        <div className='estimator__metric'><small>PACE</small><b>{item.speed.toFixed(1)} /10</b></div>
                        <div className='estimator__metric'><small>GAP / DURATION</small><b>{item.gapTicks === null ? '—' : `${item.gapTicks.toFixed(1)} ticks`}</b><small>{item.gapSeconds === null ? 'time n/a' : `${item.gapSeconds.toFixed(1)} sec avg`}</small></div>
                        <div className='estimator__metric'><small>LAST SEEN</small><b>{item.age === null ? '—' : item.age === 0 ? 'Now' : `${item.age} ticks`}</b></div>
                    </div>)}
                </div>
                <div className='estimator__legend'>Shift compares the newest half with the older half · Gap/duration is average ticks and elapsed seconds between appearances · pace is appearances per 10 ticks.</div>
            </section>
            <section className='estimator__panel'>
                <header className='estimator__panel-head'><div><h3>Group tracker</h3><p>Configure digit sets and inspect observed hit frequency.</p></div></header>
                <div className='estimator__group-config'><div><label>Group A digits</label><div className='estimator__digit-picks'>{Array.from({ length: 10 }, (_, d) => <button key={d} type='button' aria-pressed={groupA.includes(d)} className={groupA.includes(d) ? 'is-selected' : ''} onClick={() => toggleDigit(d)}>{d}</button>)}</div></div><div className='estimator__group-row'><span>Group B</span><b>{formatDigits(complement)}</b><small>Remaining digits</small></div></div>
                <div className='estimator__group-bars'>{([{ key: 'A', count: current.aCount, pct: current.aPct }, { key: 'B', count: current.bCount, pct: current.bPct }] as const).map(group => <div className={`estimator__group-card ${leading === group.key ? 'is-leading' : ''}`} key={group.key}><div><strong>Group {group.key}</strong><b>{group.pct.toFixed(1)}%</b></div><div className='estimator__track'><i style={{ width: `${group.pct}%` }} /></div><small>{group.key === 'A' ? formatDigits(groupA) : formatDigits(complement)} · {group.count} hits</small><span>Observed group frequency, not contract win probability</span></div>)}</div>
                <div className='estimator__anim'><div className='estimator__anim-title'>Recent digit flow <small>newest on right</small></div><div className='estimator__flow'>{latestDigits.length ? latestDigits.map((d, i) => <i key={`${i}-${d}`} className={groupA.includes(d) ? 'group-a' : 'group-b'} style={{ animationDelay: `${i * 35}ms` }} title={`Digit ${d}`}>{d}</i>) : <span>Waiting for ticks…</span>}</div></div>
            </section>
        </div>
        <section className='estimator__panel estimator__relation'>
            <header className='estimator__panel-head'><div><h3>Same-digit relation across volatilities</h3><p>Each cell is that digit’s percentage in the symbol’s rolling 50-tick window.</p></div></header>
            <div className='estimator__relation-scroll'><div className='estimator__relation-grid'><span className='corner'>Digit</span>{ALL_SYMBOLS.map(sym => <span className={sym === symbol ? 'selected-col' : ''} key={sym}>{(SYMBOL_LABELS[sym] || sym).replace('Volatility ', 'Vol. ')}</span>)}{Array.from({ length: 10 }, (_, digit) => <React.Fragment key={digit}><b className='row-digit'>{digit}</b>{ALL_SYMBOLS.map(sym => { const value = metricsBySymbol[sym][digit]?.pct || 0; return <span className={`relation-cell ${sym === symbol ? 'selected-col' : ''}`} key={`${digit}-${sym}`} title={`Digit ${digit} · ${SYMBOL_LABELS[sym] || sym}: ${value.toFixed(1)}%`}><i style={{ opacity: Math.min(0.9, 0.16 + value / 35) }} />{value.toFixed(1)}%</span>; })}</React.Fragment>)}</div></div>
        </section>
        <section className='estimator__panel estimator__helper'>
            <header className='estimator__panel-head'><div><h3>Volatility matcher</h3><p>Compare each market’s last 50 ticks; candidate is based on recent group frequency only.</p></div><div className='estimator__matcher-controls'><label>Look for<select value={target} onChange={e => setTarget(e.target.value as 'A' | 'B' | 'either')}><option value='either'>Either group</option><option value='A'>Group A</option><option value='B'>Group B</option></select></label><label>Min. frequency<input type='number' min={10} max={90} step={1} value={minimum} onChange={e => setMinimum(Math.max(10, Math.min(90, Number(e.target.value) || 10)))} />%</label></div></header>
            <div className={`estimator__recommendation ${bestSuggestion ? 'is-match' : ''}`}><b>{bestSuggestion ? 'Best matching snapshot' : 'No current match'}</b><span>{bestSuggestion ? `${SYMBOL_LABELS[bestSuggestion.sym] || bestSuggestion.sym} · Group ${bestSuggestion.chosen} · ${bestSuggestion.rate.toFixed(1)}% observed in 50 ticks` : 'Wait for more data or adjust the frequency threshold. No market is being recommended as a trade.'}</span>{bestSuggestion && bestSuggestion.sym !== symbol && <button type='button' onClick={() => onSelectSymbol(bestSuggestion.sym)}>View this volatility</button>}</div>
            <div className='estimator__market-table'><div className='estimator__market-head'><span>Volatility</span><span>Last digit</span><span>Group A</span><span>Group B</span><span>Leading</span></div>{ALL_SYMBOLS.map(sym => { const rows = metricsBySymbol[sym]; const s = groupSummary(rows); const recentTick = (allTicks[sym] || []).slice(-1)[0]; const recentDigit = recentTick ? lastDigit(recentTick.quote, sym) : '—'; const best = suggestions.find(item => item.sym === sym); return <div className={`estimator__market-row ${sym === symbol ? 'is-active' : ''}`} key={sym}><span>{SYMBOL_LABELS[sym] || sym}</span><b>{recentDigit}</b><b>{s.aPct.toFixed(1)}%</b><b>{s.bPct.toFixed(1)}%</b><strong>{s.aPct >= s.bPct ? 'A' : 'B'}{best?.ready ? ' · meets setup' : ''}</strong></div>; })}</div>
            <footer className='estimator__disclaimer'>A 50-tick sample is descriptive, not predictive. Digit frequencies can vary randomly; neither the matcher nor “group hit rate” represents a verified trading win rate. Confirm with your own tested entry/exit rules and risk limits.</footer>
        </section>
    </div>;
};

export default Estimator;
