import React, { useState, useEffect, useCallback } from 'react';
import { generateOAuthURL } from '@/components/shared';
import './LoginScreen.scss';

const FEATURES = [
    { number: '01', title: 'Build a strategy', description: 'Shape your trading rules with a visual, no-code workflow.' },
    { number: '02', title: 'Test virtually', description: 'Explore ideas in a virtual environment before going live.' },
    { number: '03', title: 'Review clearly', description: 'Follow activity and performance from one focused workspace.' },
];

const safeParse = (raw: string | null): unknown => {
    if (!raw) return null;
    try {
        return JSON.parse(raw);
    } catch {
        return null;
    }
};

const isUserLoggedIn = () => {
    if (localStorage.getItem('active_loginid')) return true;
    const accountsList = safeParse(localStorage.getItem('accountsList'));
    if (accountsList && typeof accountsList === 'object' && Object.keys(accountsList as Record<string, unknown>).length > 0) {
        return true;
    }
    // Treat a valid OAuth token as logged-in while the async accounts fetch completes.
    const authInfo = safeParse(localStorage.getItem('auth_info'));
    if (authInfo && typeof authInfo === 'object') {
        const info = authInfo as { access_token?: string; expires_at?: number };
        if (info.access_token && (!info.expires_at || Date.now() < info.expires_at * 1000)) return true;
    }
    return false;
};

const isOAuthCallbackInProgress = () => {
    const path = window.location.pathname;
    if (path.includes('/callback') || path.includes('/endpoint')) return true;
    const params = new URLSearchParams(window.location.search);
    return params.has('code') || params.has('state') || params.has('error');
};

const StandaloneLoginScreen: React.FC = () => {
    const [show, setShow] = useState(() => !isUserLoggedIn() && !isOAuthCallbackInProgress());
    const [visible, setVisible] = useState(false);
    const [isNewLoginLoading, setIsNewLoginLoading] = useState(false);
    const [isNewSignupLoading, setIsNewSignupLoading] = useState(false);
    const [newLoginError, setNewLoginError] = useState('');

    useEffect(() => {
        if (!show) return;
        const t = setTimeout(() => setVisible(true), 60);
        return () => clearTimeout(t);
    }, [show]);

    useEffect(() => {
        const check = () => setShow(!isUserLoggedIn() && !isOAuthCallbackInProgress());
        const interval = setInterval(check, 800);
        window.addEventListener('storage', check);
        return () => {
            clearInterval(interval);
            window.removeEventListener('storage', check);
        };
    }, []);

    const handleNewAccountsLogin = useCallback(async (e: React.MouseEvent) => {
        e.preventDefault();
        if (isNewLoginLoading) return;
        setIsNewLoginLoading(true);
        setNewLoginError('');
        try {
            const url = await generateOAuthURL();
            if (url) {
                window.location.replace(url);
            } else {
                setIsNewLoginLoading(false);
                setNewLoginError('We couldn’t start sign-in. Please try again.');
            }
        } catch (error) {
            console.error('[Login]', error);
            setIsNewLoginLoading(false);
            setNewLoginError('We couldn’t start sign-in. Please try again.');
        }
    }, [isNewLoginLoading]);

    const handleNewAccountsSignup = useCallback(async (e: React.MouseEvent) => {
        e.preventDefault();
        if (isNewSignupLoading) return;
        setIsNewSignupLoading(true);
        setNewLoginError('');
        try {
            const url = await generateOAuthURL('registration');
            if (url) {
                window.location.replace(url);
            } else {
                setIsNewSignupLoading(false);
                setNewLoginError('We couldn’t start account creation. Please try again.');
            }
        } catch (error) {
            console.error('[Signup]', error);
            setIsNewSignupLoading(false);
            setNewLoginError('We couldn’t start account creation. Please try again.');
        }
    }, [isNewSignupLoading]);

    if (!show) return null;

    return (
        <main className={`login-screen${visible ? ' login-screen--visible' : ''}`}>
            <div className='login-screen__ambient' aria-hidden='true' />
            <header className='login-screen__header'>
                <a className='login-screen__brand' href='/' aria-label='Makoti Traders home'>
                    <span className='login-screen__brand-mark' aria-hidden='true'>M</span>
                    <span className='login-screen__brand-name'>MAKOTI <strong>TRADERS</strong></span>
                </a>
                <a
                    className='login-screen__support-link'
                    href='https://whatsapp.com/channel/0029VbBmfLc3LdQbqcezuz0d'
                    target='_blank'
                    rel='noopener noreferrer'
                >
                    <span className='login-screen__support-dot' aria-hidden='true' />
                    Community &amp; support <span aria-hidden='true'>↗</span>
                </a>
            </header>

            <section className='login-screen__content' aria-label='Sign in to Makoti Traders'>
                <div className='login-screen__story'>
                    <div className='login-screen__eyebrow'><span /> A purposeful trading workspace</div>
                    <h1 className='login-screen__headline'>Trade with clarity.<br /><em>Build with control.</em></h1>
                    <p className='login-screen__intro'>
                        Bring your Deriv trading workflow into focus. Create strategies, explore them virtually,
                        and keep your activity in one thoughtfully designed workspace.
                    </p>

                    <div className='login-screen__workflow' aria-label='A simple workflow'>
                        {FEATURES.map(feature => (
                            <div className='login-screen__workflow-item' key={feature.number}>
                                <span className='login-screen__workflow-number'>{feature.number}</span>
                                <div>
                                    <h2>{feature.title}</h2>
                                    <p>{feature.description}</p>
                                </div>
                            </div>
                        ))}
                    </div>

                    <div className='login-screen__market-card' aria-hidden='true'>
                        <div className='login-screen__market-card-top'>
                            <span>YOUR WORKFLOW, IN VIEW</span>
                            <span className='login-screen__live-label'><i /> BUILT FOR FOCUS</span>
                        </div>
                        <div className='login-screen__chart-wrap'>
                            <svg className='login-screen__chart' viewBox='0 0 560 106' preserveAspectRatio='none' focusable='false'>
                                <defs>
                                    <linearGradient id='makoti-chart-fill' x1='0' x2='0' y1='0' y2='1'>
                                        <stop offset='0%' stopColor='#d6ae63' stopOpacity='.23' />
                                        <stop offset='100%' stopColor='#d6ae63' stopOpacity='0' />
                                    </linearGradient>
                                </defs>
                                <path className='login-screen__chart-area' d='M0 83 C24 81 25 68 48 72 S79 85 102 62 S134 55 153 65 S181 54 202 59 S231 71 252 47 S285 58 307 42 S337 49 357 32 S390 45 411 35 S442 49 462 23 S495 36 514 15 S541 24 560 8 V106 H0Z' />
                                <path className='login-screen__chart-line' d='M0 83 C24 81 25 68 48 72 S79 85 102 62 S134 55 153 65 S181 54 202 59 S231 71 252 47 S285 58 307 42 S337 49 357 32 S390 45 411 35 S442 49 462 23 S495 36 514 15 S541 24 560 8' />
                            </svg>
                        </div>
                        <div className='login-screen__market-card-bottom'>
                            <span>Strategy tools</span><span>Virtual practice</span><span>Clear reporting</span>
                        </div>
                    </div>
                </div>

                <aside className='login-screen__auth-panel'>
                    <div className='login-screen__auth-card'>
                        <div className='login-screen__secure-label'><span aria-hidden='true'>✓</span> SECURE SIGN-IN</div>
                        <h2 className='login-screen__auth-title'>Welcome back</h2>
                        <p className='login-screen__auth-copy'>Sign in with your Deriv account to continue to Makoti Traders.</p>

                        <button
                            className='login-screen__btn login-screen__btn--login'
                            onClick={handleNewAccountsLogin}
                            disabled={isNewLoginLoading || isNewSignupLoading}
                            type='button'
                        >
                            <span>{isNewLoginLoading ? 'Connecting to Deriv…' : 'Continue with Deriv'}</span>
                            {!isNewLoginLoading && <span className='login-screen__btn-arrow' aria-hidden='true'>→</span>}
                        </button>

                        {newLoginError && <p className='login-screen__error' role='alert'>{newLoginError}</p>}

                        <div className='login-screen__divider'><span>NEW TO DERIV?</span></div>

                        <button
                            className='login-screen__btn login-screen__btn--create'
                            onClick={handleNewAccountsSignup}
                            disabled={isNewSignupLoading || isNewLoginLoading}
                            type='button'
                        >
                            {isNewSignupLoading ? 'Opening secure registration…' : 'Create a Deriv account'}
                        </button>

                        <p className='login-screen__redirect-note'>You’ll be redirected to Deriv to authenticate securely.</p>

                        <div className='login-screen__trust-note'>
                            <span className='login-screen__trust-icon' aria-hidden='true'>⌑</span>
                            <span>Your Deriv credentials are entered on Deriv—not on this site.</span>
                        </div>
                    </div>
                    <p className='login-screen__risk-note'>Trading involves risk. Consider your objectives and experience before trading.</p>
                </aside>
            </section>

            <footer className='login-screen__footer'>
                <span>© {new Date().getFullYear()} Makoti Traders</span>
                <span className='login-screen__footer-separator' aria-hidden='true'>·</span>
                <span>Trading tools for Deriv</span>
                <a className='login-screen__footer-link' href='/about/'>About</a>
                <a className='login-screen__footer-link' href='/privacy/'>Privacy</a>
                <span className='login-screen__footer-right'>Powered by Deriv</span>
            </footer>
        </main>
    );
};

export default StandaloneLoginScreen;
