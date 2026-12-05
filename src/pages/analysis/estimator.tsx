import React, { useEffect, useMemo, useRef, useState } from 'react';
import { onNewSystemMessage } from '@/auth/NewDerivAuth';
import { ALL_SYMBOLS, PIP_SIZES, SYMBOL_LABELS } from '@/components/makoti-widget/makoti-ws';

type Tick = { p: number; t: number; quote: string };
type SymbolTicks = Record<string, Tick[]>;
type View = 'overview' | 'digits' | 'groups' | 'markets' | 'relations';
const WINDOW = 50;
const GROUP_STORAGE = 'analysis_estimator_group_a';
const VIEWS: { key: View; label: string }[] = [
    { key: 'overview', label: 'Overview' },
    { key: 'digits', label: 'Digits' },
    { key: 'groups', label: 'Groups' },
    { key: 'markets', label: 'Markets' },
    { key: 'relations', label: 'Relations' },
];

const lastDigit = (quote: string | number, symbol: string) => {
    const precision = PIP_SIZES[symbol];
    const normalized = Number.isFinite(Number(quote)) && precision !== undefined ? Number(quote).toFixed(precision) : String(quote);
    const found = normalized.match(/\d/g);
    return found?.length ? Number(found[found.length - 1]) : 0;
};
const formatDigits = (digits: number[], descending = false) => digits.slice().sort((a, b) => descending ? b - a : a - b).join(', ');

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
    const split = Math.floor(digits.length / 2);
    const previous = digits.slice(0, split);
    const recent = digits.slice(split);
    return Array.from({ length: 10 }, (_, digit) => {
        const positions = digits.flatMap((value, index) => value === digit ? [index] : []);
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
            pct: digits.length ? positions.length / digits.length * 100 : 0,
            delta: recentCount / Math.max(1, recent.length) * 100 - previousCount / Math.max(1, previous.length) * 100,
            speed: recent.length ? recentCount / recent.length * 10 : 0,
            gapTicks: positions.length > 1 ? (positions[positions.length - 1] - positions[0]) / (positions.length - 1) : null,
            gapSeconds: timedGaps.length ? timedGaps.reduce((sum, value) => sum + value, 0) / timedGaps.length : null,
            age: positions.length ? digits.length - 1 - positions[positions.length - 1] : null,
        };
    });
};

const Estimator = ({ symbol, ticks, onSelectSymbol }: { symbol: string; ticks: Tick[]; onSelectSymbol: (symbol: string) => void }) => {
    const [groupA, setGroupA] = useState<number[]>(readGroup);
    const [target, setTarget] = useState<'A' | 'B' | 'either'>('either');
    const [minimum, setMinimum] = useState(30);
    const [view, setView] = useState<View>('overview');
    const [refreshKey, setRefreshKey] = useState(0);
    const [allTicks, setAllTicks] = useState<SymbolTicks>({});
    const [status, setStatus] = useState('Connecting…');
    const [busy, setBusy] = useState(true);
    const streamRef = useRef<SymbolTicks>({});

    useEffect(() => {
        try { localStorage.setItem(GROUP_STORAGE, JSON.stringify(groupA)); } catch {}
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
                    if (data.error.code === 'AlreadySubscribed') setStatus(`Sharing live feeds · ${SYMBOL_LABELS[sym] || sym}`);
                    requestSymbols.delete(requestId);
                }
                return;
            }
            if (data?.msg_type === 'history' && requestSymbols.has(requestId)) {
                const sym = requestSymbols.get(requestId)!;
                requestSymbols.delete(requestId);
                // The live subscription also answers with a one-tick history.
                // Capture its id, but never let that snapshot replace the 50-tick seed.
                if (streamSymbols.has(requestId)) {
                    if (data.subscription?.id) subscriptions.add(data.subscription.id);
                    return;
                }
                const prices = data.history?.prices;
                const times = data.history?.times;
                if (!Array.isArray(prices)) return;
                const offset = Math.max(0, prices.length - WINDOW);
                const history: Tick[] = prices.slice(-WINDOW).map((price: any, index: number) => ({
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
                    setStatus('10 feeds live · 50 ticks each');
                } else setStatus(`Loading feeds · ${seeded.size}/${ALL_SYMBOLS.length}`);
            }
            if (data?.msg_type === 'tick' && ALL_SYMBOLS.includes(data.tick?.symbol)) {
                const sym = data.tick.symbol;
                if (!seeded.has(sym)) return;
                const quote = String(data.tick.quote);
                const epoch = Number(data.tick.epoch) || Math.floor(Date.now() / 1000);
                const key = `${epoch}|${quote}`;
                if (overlap.get(sym) === key) { overlap.delete(sym); return; }
                const current = streamRef.current[sym] || [];
                if (current[current.length - 1] && `${current[current.length - 1].t}|${current[current.length - 1].quote}` === key) return;
                publish({ ...streamRef.current, [sym]: [...current, { p: Number(data.tick.quote), t: epoch, quote }].slice(-WINDOW) });
                if (data.subscription?.id && streamSymbols.get(requestId) === sym) subscriptions.add(data.subscription.id);
            }
        });
        const start = () => {
            if (stopped || started) return;
            const ws = window._newSystemWS;
            if (!ws || ws.readyState !== WebSocket.OPEN) return;
            started = true;
            seeded.clear();
            requestSymbols.clear();
            streamSymbols.clear();
            overlap.clear();
            publish({});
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
    const leastBySymbol = useMemo(() => Object.fromEntries(ALL_SYMBOLS.map(sym => {
        const values = allTicks[sym]?.length ? metricsBySymbol[sym] : [];
        const minimumPct = values.length ? Math.min(...values.map(item => item.pct)) : null;
        return [sym, minimumPct === null ? [] : values.filter(item => item.pct === minimumPct)];
    })) as Record<string, ReturnType<typeof getMetrics>>, [metricsBySymbol, allTicks]);
    const leastAcrossFeeds = ALL_SYMBOLS.flatMap(sym => leastBySymbol[sym].map(item => ({ ...item, sym })));
    const globalMinimumPct = leastAcrossFeeds.length ? Math.min(...leastAcrossFeeds.map(item => item.pct)) : null;
    const globalLeast = globalMinimumPct === null ? [] : leastAcrossFeeds.filter(item => item.pct === globalMinimumPct);
    // The selected volatility is the sole source for all digit and group cards.
    const selectedTicks = (allTicks[symbol]?.length ? allTicks[symbol] : ticks).slice(-WINDOW);
    const metrics = allTicks[symbol]?.length ? metricsBySymbol[symbol] : getMetrics(ticks, symbol);
    const complement = Array.from({ length: 10 }, (_, i) => i).filter(d => !groupA.includes(d));
    const groupSummary = (source: typeof metrics) => {
        const aCount = source.filter(item => groupA.includes(item.digit)).reduce((sum, item) => sum + item.count, 0);
        const bCount = source.filter(item => complement.includes(item.digit)).reduce((sum, item) => sum + item.count, 0);
        const total = aCount + bCount || 1;
        return { aCount, bCount, aPct: aCount / total * 100, bPct: bCount / total * 100 };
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
    const latestDigits = selectedTicks.slice(-12).map(t => lastDigit(t.quote, symbol));
    const toggleDigit = (digit: number) => setGroupA(previous => {
        const next = previous.includes(digit) ? previous.filter(value => value !== digit) : [...previous, digit];
        return next.length === 0 || next.length === 10 ? previous : next.sort((a, b) => a - b);
    });

    const renderGroupStats = () => <div className='estimator__group-bars'>
        {[{ key: 'A', count: current.aCount, pct: current.aPct }, { key: 'B', count: current.bCount, pct: current.bPct }].map(group => <article className={`estimator__group-card ${leading === group.key ? 'is-leading' : ''}`} key={group.key}>
            <div><strong>Group {group.key}</strong><b>{group.pct.toFixed(1)}%</b></div>
            <div className='estimator__track'><i style={{ width: `${group.pct}%` }} /></div>
            <small>{group.key === 'A' ? formatDigits(groupA) : formatDigits(complement, true)} · {group.count} hits</small>
        </article>)}
    </div>;

    return <div className='estimator' data-active-symbol={symbol}>
        <header className='estimator__topline'>
            <div className='estimator__title'><span className='estimator__eyebrow'>LIVE DIGIT INTELLIGENCE</span><h2>Estimator <span>{SYMBOL_LABELS[symbol] || symbol}</span></h2></div>
            <div className='estimator__top-actions'><span className={`estimator__connection ${busy ? 'is-loading' : 'is-live'}`}><i />{status}</span><button type='button' className='estimator__refresh' onClick={() => setRefreshKey(value => value + 1)}>Refresh feeds</button></div>
        </header>
        <div className='estimator__summary-grid'>
            <div className='estimator__summary'><span>Window</span><strong>{selectedTicks.length}<small> / 50</small></strong></div>
            <div className='estimator__summary'><span>Leading group</span><strong>Group {leading}</strong><small>{Math.max(current.aPct, current.bPct).toFixed(1)}% observed</small></div>
            <div className='estimator__summary'><span>Top digit</span><strong>{metrics.slice().sort((a, b) => b.pct - a.pct)[0]?.digit ?? '—'}</strong><small>{(metrics.slice().sort((a, b) => b.pct - a.pct)[0]?.pct ?? 0).toFixed(1)}%</small></div>
            <div className='estimator__summary'><span>Cross-market</span><strong>{bestSuggestion ? SYMBOL_LABELS[bestSuggestion.sym] || bestSuggestion.sym : 'No match'}</strong><small>{bestSuggestion ? `Group ${bestSuggestion.chosen} · ${bestSuggestion.rate.toFixed(1)}%` : `Below ${minimum}% threshold`}</small></div>
        </div>
        <nav className='estimator__views' aria-label='Estimator views'>{VIEWS.map(item => <button type='button' key={item.key} className={view === item.key ? 'is-active' : ''} aria-pressed={view === item.key} onClick={() => setView(item.key)}>{item.label}</button>)}</nav>
        <main className='estimator__view' key={view}>
            {view === 'overview' && <div className='estimator__overview'>
                <section className='estimator__panel'><header className='estimator__panel-head'><div><h3>Selected volatility · {SYMBOL_LABELS[symbol] || symbol}</h3><p>Live digit-group balance from its rolling 50 ticks.</p></div></header>{renderGroupStats()}<div className='estimator__anim-title'>Recent digits <small>newest on right</small></div><div className='estimator__flow'>{latestDigits.length ? latestDigits.map((digit, index) => <i key={`${index}-${digit}`} className={groupA.includes(digit) ? 'group-a' : 'group-b'} title={`Digit ${digit}`}>{digit}</i>) : <span>Waiting for this volatility’s 50-tick history…</span>}</div></section>
                <section className='estimator__panel'><header className='estimator__panel-head'><div><h3>Volatility matcher</h3><p>Rank symbols by the configured group frequency.</p></div></header><div className='estimator__matcher-controls'><label>Look for<select value={target} onChange={e => setTarget(e.target.value as 'A' | 'B' | 'either')}><option value='either'>Either group</option><option value='A'>Group A</option><option value='B'>Group B</option></select></label><label>Minimum<input type='number' min={10} max={90} value={minimum} onChange={e => setMinimum(Math.max(10, Math.min(90, Number(e.target.value) || 10)))} />%</label></div><div className={`estimator__recommendation ${bestSuggestion ? 'is-match' : ''}`}><b>{bestSuggestion ? `Match · ${SYMBOL_LABELS[bestSuggestion.sym] || bestSuggestion.sym}` : 'No match yet'}</b><span>{bestSuggestion ? `Group ${bestSuggestion.chosen} · ${bestSuggestion.rate.toFixed(1)}% in its 50-tick window` : 'No market meets this threshold.'}</span>{bestSuggestion && bestSuggestion.sym !== symbol && <button type='button' onClick={() => onSelectSymbol(bestSuggestion.sym)}>View market</button>}</div><small className='estimator__note'>Frequency screen only; not a trade signal or measured contract win rate.</small></section>
            </div>}
            {view === 'digits' && <section className='estimator__panel estimator__digits-panel'><header className='estimator__panel-head'><div><h3>Digit momentum · {SYMBOL_LABELS[symbol] || symbol}</h3><p>Share, half-window change, pace, recurrence duration and last appearance.</p></div></header><div className='estimator__digit-list'>{metrics.map(item => <div className='estimator__digit-row' key={item.digit}><b className='estimator__digit'>{item.digit}</b><div className='estimator__digit-main'><div className='estimator__digit-line'><strong>{item.pct.toFixed(1)}%</strong><span>{item.count}/{selectedTicks.length}</span><em className={item.delta >= 0 ? 'positive' : 'negative'}>{item.delta >= 0 ? '+' : ''}{item.delta.toFixed(1)} pp</em></div><div className='estimator__track'><i style={{ width: `${Math.min(100, item.pct)}%` }} /></div></div><div className='estimator__metric'><small>PACE</small><b>{item.speed.toFixed(1)}/10</b></div><div className='estimator__metric'><small>AVG RECURRENCE</small><b>{item.gapTicks === null ? '—' : `${item.gapTicks.toFixed(1)} ticks`}</b><small>{item.gapSeconds === null ? 'time n/a' : `${item.gapSeconds.toFixed(1)} sec`}</small></div><div className='estimator__metric'><small>LAST SEEN</small><b>{item.age === null ? '—' : item.age === 0 ? 'Now' : `${item.age} ticks`}</b></div></div>)}</div><div className='estimator__legend'>Momentum = newest 25-tick share minus preceding 25-tick share. Recurrence duration is descriptive.</div></section>}
            {view === 'groups' && <div className='estimator__overview'><section className='estimator__panel'><header className='estimator__panel-head'><div><h3>Configure groups</h3><p>Group B is the remaining digits. Defaults: A = 0–4, B = 9–5.</p></div></header><div className='estimator__group-config'><label>Group A digits</label><div className='estimator__digit-picks'>{Array.from({ length: 10 }, (_, digit) => <button key={digit} type='button' aria-pressed={groupA.includes(digit)} className={groupA.includes(digit) ? 'is-selected' : ''} onClick={() => toggleDigit(digit)}>{digit}</button>)}</div><div className='estimator__group-row'><span>Group B</span><b>{formatDigits(complement, true)}</b></div></div>{renderGroupStats()}</section><section className='estimator__panel'><header className='estimator__panel-head'><div><h3>Group activity</h3><p>Appearance share in {SYMBOL_LABELS[symbol] || symbol} · last {selectedTicks.length} of 50 ticks.</p></div></header><div className='estimator__group-bars'>{[{ key: 'A', pct: current.aPct }, { key: 'B', pct: current.bPct }].map(group => <div className={`estimator__group-card ${leading === group.key ? 'is-leading' : ''}`} key={group.key}><div><strong>Group {group.key} dominance</strong><b>{group.pct.toFixed(1)}%</b></div><div className='estimator__track'><i style={{ width: `${group.pct}%` }} /></div><small>Observed group hits · {group.key === 'A' ? formatDigits(groupA) : formatDigits(complement, true)}</small></div>)}</div><div className='estimator__anim-title'>Live appearance sequence <small>newest on right</small></div><div className='estimator__flow'>{latestDigits.map((digit, index) => <i key={`${index}-${digit}`} className={groupA.includes(digit) ? 'group-a' : 'group-b'}>{digit}</i>)}</div><small className='estimator__note'>Group frequency is not contract win probability.</small></section></div>}
            {view === 'markets' && <section className='estimator__panel estimator__table-panel'><header className='estimator__panel-head'><div><h3>All-volatility snapshot</h3><p>Each row is independently updated from that symbol’s last 50 ticks.</p></div></header><div className='estimator__market-table'><div className='estimator__market-head'><span>Volatility</span><span>Last digit</span><span>Group A</span><span>Group B</span><span>Leading</span></div>{ALL_SYMBOLS.map(sym => { const s = groupSummary(metricsBySymbol[sym]); const latest = (allTicks[sym] || []).slice(-1)[0]; const best = suggestions.find(item => item.sym === sym); return <button type='button' className={`estimator__market-row ${sym === symbol ? 'is-active' : ''}`} key={sym} onClick={() => onSelectSymbol(sym)}><span>{SYMBOL_LABELS[sym] || sym}</span><b>{latest ? lastDigit(latest.quote, sym) : '—'}</b><b>{s.aPct.toFixed(1)}%</b><b>{s.bPct.toFixed(1)}%</b><strong>{s.aPct >= s.bPct ? 'A' : 'B'}{best?.ready ? ' · meets' : ''}</strong></button>; })}</div><small className='estimator__note'>Select a row to focus the Analysis volatility. Refreshing feeds never changes it.</small></section>}
            {view === 'relations' && <section className='estimator__panel estimator__relation'>
                <header className='estimator__panel-head'><div><h3>Same-digit relation across volatilities</h3><p>Cell values compare each digit’s share of the rolling 50 ticks. The final row identifies the least-seen digit(s) in each volatility.</p></div></header>
                <div className='estimator__least-summary'>
                    <strong>Lowest across loaded feeds</strong>
                    <span>{globalLeast.length ? `Digit ${globalLeast[0].digit} · ${SYMBOL_LABELS[globalLeast[0].sym] || globalLeast[0].sym} · ${globalLeast[0].pct.toFixed(1)}%${globalLeast.length > 1 ? ` · ${globalLeast.length} tied minima` : ''}` : 'Waiting for volatility histories…'}</span>
                </div>
                <div className='estimator__relation-scroll'>
                    <div className='estimator__relation-grid'>
                        <span className='corner'>Digit</span>{ALL_SYMBOLS.map(sym => <span className={sym === symbol ? 'selected-col' : ''} key={sym}>{(SYMBOL_LABELS[sym] || sym).replace('Volatility ', 'Vol. ')}</span>)}
                        {Array.from({ length: 10 }, (_, digit) => <React.Fragment key={digit}><b className='row-digit'>{digit}</b>{ALL_SYMBOLS.map(sym => { const value = metricsBySymbol[sym][digit]?.pct || 0; const ready = (allTicks[sym] || []).length > 0; return <span className={`relation-cell ${sym === symbol ? 'selected-col' : ''}`} key={`${digit}-${sym}`} title={`Digit ${digit} · ${SYMBOL_LABELS[sym] || sym}: ${ready ? `${value.toFixed(1)}%` : 'waiting for history'}`}><i style={{ opacity: ready ? Math.min(0.9, 0.16 + value / 35) : 0 }} />{ready ? `${value.toFixed(1)}%` : '—'}</span>; })}</React.Fragment>)}
                        <b className='row-digit least-row-label'>Least</b>{ALL_SYMBOLS.map(sym => { const least = leastBySymbol[sym]; const label = least.length ? `${least.map(item => item.digit).join(', ')} · ${least[0].pct.toFixed(1)}%` : '—'; return <span className={`least-cell ${sym === symbol ? 'selected-col' : ''}`} key={`least-${sym}`} title={`${SYMBOL_LABELS[sym] || sym}: least-seen ${label}`}>{label}</span>; })}
                    </div>
                </div>
                <small className='estimator__note'>Lowest means the minimum observed frequency in each loaded 50-tick sample; ties are shown together.</small>
            </section>}
        </main>
        <footer className='estimator__footnote'>50-tick frequencies are descriptive, not predictive; no displayed rate is a guaranteed win probability.</footer>
    </div>;
};

export default Estimator;
