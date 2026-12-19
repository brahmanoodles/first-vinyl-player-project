// Vinyl Player - syncs the record on the turntable with what you're playing on Spotify.
//
// How it works:
//   1. You sign in with Spotify (PKCE flow - runs fully in the browser, no server or secret needed).
//   2. Every few seconds we ask Spotify "what's playing right now?".
//   3. When the song changes, the old record lifts off, and a new one drops on with the
//      album art on its label and on the sleeve. The vinyl is tinted to match the cover.
//   4. The record spins while the song plays, and stops when you pause.

(() => {
    'use strict';

    // ---------- Settings ----------
    const config = window.VINYL_CONFIG || {};
    const CLIENT_ID = (config.SPOTIFY_CLIENT_ID || '').trim();
    const REDIRECT_URI = (config.REDIRECT_URI || '').trim() || window.location.origin + window.location.pathname;
    const SCOPES = [
        'user-read-currently-playing',
        'user-read-playback-state',
        'user-modify-playback-state', // play / pause / skip (needs Spotify Premium)
    ].join(' ');
    const POLL_MS = 5000;           // how often to check Spotify while the tab is open
    const HIDDEN_POLL_MS = 15000;   // slower when the tab is in the background
    const DEFAULT_VINYL = '#151515';
    const DEFAULT_BG = '#2c1810';

    // ---------- Page elements ----------
    const $ = (id) => document.getElementById(id);
    const els = {
        vinyl: $('vinyl'),
        holder: $('vinylHolder'),
        tonearm: $('tonearm'),
        labelArt: $('labelArt'),
        labelText: $('labelText'),
        sleeve: $('sleeve'),
        sleeveArt: $('sleeveArt'),
        sleeveEmpty: $('sleeveEmpty'),
        playBtn: $('playBtn'),
        prevBtn: $('prevBtn'),
        nextBtn: $('nextBtn'),
        speedBtns: document.querySelectorAll('.speed-btn'),
        rpmBadge: $('rpmBadge'),
        trackName: $('trackName'),
        artistName: $('artistName'),
        albumName: $('albumName'),
        progressBar: $('progressBar'),
        elapsed: $('elapsed'),
        duration: $('duration'),
        device: $('device'),
        message: $('message'),
        spotifyLink: $('spotifyLink'),
        connectPanel: $('connectPanel'),
        loginBtn: $('loginBtn'),
        logoutBtn: $('logoutBtn'),
        hint: $('hint'),
        embed: $('spotifyEmbed'),
    };

    const state = {
        connected: false,
        isPlaying: false,
        speed: 33,
        trackId: null,
        progressMs: 0,
        durationMs: 0,
        lastSync: 0,
        swapping: false,
        swapCount: 0,
        pollTimer: null,
        backoffUntil: 0,
        endPollFor: null,
    };

    // ---------- Small helpers ----------
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));

    const store = {
        get(key) { try { return localStorage.getItem(key); } catch { return null; } },
        set(key, value) { try { localStorage.setItem(key, value); } catch { /* storage blocked */ } },
        remove(key) { try { localStorage.removeItem(key); } catch { /* storage blocked */ } },
    };

    function formatTime(ms) {
        const total = Math.max(0, Math.floor(ms / 1000));
        const m = Math.floor(total / 60);
        const s = String(total % 60).padStart(2, '0');
        return `${m}:${s}`;
    }

    function showMessage(text) {
        els.message.textContent = text || '';
        els.message.hidden = !text;
    }

    class ApiError extends Error {
        constructor(status, message) {
            super(message);
            this.status = status;
        }
    }

    // ---------- Turntable visuals ----------
    function setSpinning(on) {
        els.vinyl.classList.toggle('spinning', on);
        els.tonearm.classList.toggle('playing', on && !state.swapping);
        els.playBtn.textContent = on ? '⏸' : '▶';
    }

    function setSpeed(speed) {
        state.speed = speed;
        // 33⅓ rpm = one turn every 1.8s, 45 rpm = one turn every 1.33s
        els.vinyl.style.animationDuration = speed === 45 ? '1.33s' : '1.8s';
        els.rpmBadge.textContent = speed === 45 ? '45' : '33⅓';
        els.speedBtns.forEach((b) => b.classList.toggle('active', Number(b.dataset.speed) === speed));
    }

    // Show the cover the same way it was loaded for colour reading, so the browser reuses it.
    function setCrossOrigin(on) {
        for (const img of [els.labelArt, els.sleeveArt]) {
            if (on) img.crossOrigin = 'anonymous';
            else img.removeAttribute('crossorigin');
        }
    }

    function setArt(url) {
        const has = Boolean(url);
        els.labelArt.hidden = !has;
        els.sleeveArt.hidden = !has;
        els.labelText.hidden = has;
        els.sleeveEmpty.hidden = has;
        if (has) {
            els.labelArt.src = url;
            els.sleeveArt.src = url;
        } else {
            els.labelArt.removeAttribute('src');
            els.sleeveArt.removeAttribute('src');
        }
    }

    function setColors(colors) {
        const root = document.documentElement.style;
        if (!colors) {
            root.setProperty('--vinyl', DEFAULT_VINYL);
            root.setProperty('--bg', DEFAULT_BG);
            return;
        }
        const [r, g, b] = colors.accent;
        root.setProperty('--vinyl', `rgb(${r}, ${g}, ${b})`);
        const [dr, dg, db] = colors.base.map((c) => Math.round(c * 0.55));
        root.setProperty('--bg', `rgb(${dr}, ${dg}, ${db})`);
    }

    function setText(info) {
        els.spotifyLink.hidden = !(info && info.url);
        if (info && info.url) els.spotifyLink.href = info.url;
        els.trackName.textContent = info ? info.name : 'Nothing on the platter';
        els.artistName.textContent = info ? info.artist : '';
        els.albumName.textContent = info ? info.album : '';
        document.title = info ? `${info.name} · ${info.artist}` : 'Vinyl Player';
    }

    // Picks two colours from the cover: the overall colour (for the background)
    // and the lighter "accent" colour (for the vinyl) - e.g. a brown cover with
    // tan lettering gives a tan record.
    function extractColors(url) {
        return new Promise((resolve) => {
            const img = new Image();
            img.crossOrigin = 'anonymous';
            const timer = setTimeout(() => resolve(null), 4000);
            img.onload = () => {
                clearTimeout(timer);
                try {
                    const size = 32;
                    const canvas = document.createElement('canvas');
                    canvas.width = canvas.height = size;
                    const ctx = canvas.getContext('2d', { willReadFrequently: true });
                    ctx.drawImage(img, 0, 0, size, size);
                    const data = ctx.getImageData(0, 0, size, size).data;

                    const pixels = [];
                    for (let i = 0; i < data.length; i += 4) {
                        const r = data[i], g = data[i + 1], b = data[i + 2];
                        const max = Math.max(r, g, b), min = Math.min(r, g, b);
                        pixels.push({ r, g, b, lum: (max + min) / 2, sat: max - min });
                    }

                    const average = (list) => {
                        let r = 0, g = 0, b = 0, n = 0;
                        for (const p of list) {
                            const w = 1 + p.sat / 40; // colourful pixels count more than greys
                            r += p.r * w; g += p.g * w; b += p.b * w; n += w;
                        }
                        return n ? [r / n, g / n, b / n].map(Math.round) : null;
                    };

                    const usable = pixels.filter((p) => p.lum > 12 && p.lum < 245);
                    const base = average(usable.length ? usable : pixels);
                    if (!base) return resolve(null);
                    const baseLum = (Math.max(...base) + Math.min(...base)) / 2;
                    const lighter = usable.filter((p) => p.lum > baseLum + 15);
                    const accent = lighter.length > usable.length * 0.06 ? average(lighter) : base;
                    resolve({ base, accent });
                } catch {
                    resolve(null); // the image server didn't allow reading pixels
                }
            };
            img.onerror = () => { clearTimeout(timer); resolve(null); };
            img.src = url;
        });
    }

    function preload(url) {
        return new Promise((resolve) => {
            const img = new Image();
            const timer = setTimeout(resolve, 4000);
            img.onload = img.onerror = () => { clearTimeout(timer); resolve(); };
            img.src = url;
        });
    }

    // Lift the old record off, drop the new one on.
    async function swapRecord(info) {
        const myTurn = ++state.swapCount;
        state.swapping = true;
        els.tonearm.classList.remove('playing');

        const artUrl = info && info.art;
        // Read the colours first, then (only if that failed) load the picture normally.
        // Doing both at once can make the browser mix up the two requests.
        const colorsReady = (async () => {
            if (!artUrl) return null;
            const colors = await extractColors(artUrl);
            if (!colors) await preload(artUrl);
            setCrossOrigin(Boolean(colors));
            return colors;
        })();
        const artReady = Promise.resolve();

        if (els.holder.classList.contains('has-record')) {
            els.holder.classList.remove('drop');
            els.holder.classList.add('lift');
            await wait(450);
        }

        const [colors] = await Promise.all([colorsReady, artReady]);
        if (myTurn !== state.swapCount) return; // another song came in meanwhile

        setText(info);
        setArt(artUrl);
        setColors(colors);

        els.holder.classList.remove('lift');
        els.holder.classList.add('has-record', 'drop');
        els.sleeve.classList.remove('slide-in');
        void els.sleeve.offsetWidth; // restart the sleeve animation
        els.sleeve.classList.add('slide-in');

        await wait(600);
        if (myTurn !== state.swapCount) return;
        els.holder.classList.remove('drop');
        state.swapping = false;
        setSpinning(state.isPlaying);
    }

    // Progress bar, updated every frame between Spotify checks.
    function currentProgress() {
        if (!state.durationMs) return 0;
        const extra = state.isPlaying ? performance.now() - state.lastSync : 0;
        return Math.min(state.progressMs + extra, state.durationMs);
    }

    function tick() {
        if (state.connected && state.durationMs) {
            const p = currentProgress();
            els.progressBar.style.width = `${(p / state.durationMs) * 100}%`;
            els.elapsed.textContent = formatTime(p);
            els.duration.textContent = formatTime(state.durationMs);
            // Song just ended - check right away instead of waiting for the next poll.
            if (state.isPlaying && p >= state.durationMs && state.endPollFor !== state.trackId) {
                state.endPollFor = state.trackId;
                schedulePoll(800);
            }
        }
        requestAnimationFrame(tick);
    }

    // ---------- Spotify sign-in (Authorization Code with PKCE) ----------
    let tokens = null;
    let refreshing = null;

    function loadTokens() {
        try { tokens = JSON.parse(store.get('spotify_tokens')); } catch { tokens = null; }
    }

    function saveTokens(json) {
        tokens = {
            access: json.access_token,
            refresh: json.refresh_token || (tokens && tokens.refresh),
            expiresAt: Date.now() + json.expires_in * 1000,
        };
        store.set('spotify_tokens', JSON.stringify(tokens));
    }

    function randomString(length) {
        const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
        const bytes = crypto.getRandomValues(new Uint8Array(length));
        return Array.from(bytes, (x) => chars[x % chars.length]).join('');
    }

    async function codeChallenge(verifier) {
        const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
        return btoa(String.fromCharCode(...new Uint8Array(digest)))
            .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    }

    async function login() {
        if (!CLIENT_ID) {
            showDisconnected('Add your Spotify Client ID to config.js first.');
            return;
        }
        if (!window.crypto || !crypto.subtle) {
            showDisconnected('Sign-in needs a secure page: open the site over https (or http://127.0.0.1 when testing).');
            return;
        }
        const verifier = randomString(64);
        const loginState = randomString(16);
        store.set('pkce_verifier', verifier);
        store.set('pkce_state', loginState);
        const params = new URLSearchParams({
            response_type: 'code',
            client_id: CLIENT_ID,
            scope: SCOPES,
            code_challenge_method: 'S256',
            code_challenge: await codeChallenge(verifier),
            redirect_uri: REDIRECT_URI,
            state: loginState,
        });
        window.location.href = `https://accounts.spotify.com/authorize?${params}`;
    }

    async function tokenRequest(params) {
        const res = await fetch('https://accounts.spotify.com/api/token', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ client_id: CLIENT_ID, ...params }),
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok) throw new ApiError(res.status, json.error_description || json.error || 'Sign-in failed');
        saveTokens(json);
    }

    // Runs when Spotify sends you back to the site after signing in.
    async function handleRedirect() {
        const query = new URLSearchParams(window.location.search);
        const code = query.get('code');
        const error = query.get('error');
        if (!code && !error) return null;

        window.history.replaceState({}, '', window.location.pathname); // tidy the address bar
        const expectedState = store.get('pkce_state');
        const verifier = store.get('pkce_verifier');
        store.remove('pkce_state');
        store.remove('pkce_verifier');

        if (error) return error === 'access_denied' ? 'Spotify sign-in was cancelled.' : `Spotify said: ${error}`;
        if (!verifier || query.get('state') !== expectedState) return 'Sign-in got mixed up. Please try again.';

        try {
            await tokenRequest({
                grant_type: 'authorization_code',
                code,
                redirect_uri: REDIRECT_URI,
                code_verifier: verifier,
            });
            return null;
        } catch (e) {
            return `Couldn't finish signing in: ${e.message}`;
        }
    }

    function refreshTokens() {
        if (!refreshing) {
            refreshing = (async () => {
                if (!tokens || !tokens.refresh) throw new ApiError(401, 'No refresh token');
                await tokenRequest({ grant_type: 'refresh_token', refresh_token: tokens.refresh });
            })().finally(() => { refreshing = null; });
        }
        return refreshing;
    }

    async function accessToken() {
        if (!tokens) return null;
        if (Date.now() > tokens.expiresAt - 60000) {
            try {
                await refreshTokens();
            } catch {
                logout('Your Spotify session ended. Connect again to keep syncing.');
                return null;
            }
        }
        return tokens.access;
    }

    async function api(method, path, retry = true) {
        const token = await accessToken();
        if (!token) throw new ApiError(401, 'Not connected');

        const res = await fetch(`https://api.spotify.com/v1${path}`, {
            method,
            headers: { Authorization: `Bearer ${token}` },
        });

        if (res.status === 401 && retry) {
            try { await refreshTokens(); } catch {
                logout('Your Spotify session ended. Connect again to keep syncing.');
                throw new ApiError(401, 'Session ended');
            }
            return api(method, path, false);
        }
        if (res.status === 429) {
            const seconds = parseInt(res.headers.get('Retry-After') || '10', 10);
            state.backoffUntil = Date.now() + seconds * 1000;
            throw new ApiError(429, 'Spotify asked us to slow down for a moment.');
        }
        if (res.status === 202 || res.status === 204) return null;

        const text = await res.text();
        let data = null;
        try { data = text ? JSON.parse(text) : null; } catch { data = null; }
        if (!res.ok) {
            throw new ApiError(res.status, (data && data.error && data.error.message) || res.statusText);
        }
        return data;
    }

    // ---------- Syncing with what's playing ----------
    function schedulePoll(ms) {
        clearTimeout(state.pollTimer);
        if (!state.connected) return;
        state.pollTimer = setTimeout(poll, ms ?? (document.hidden ? HIDDEN_POLL_MS : POLL_MS));
    }

    async function poll() {
        if (!state.connected) return;
        const waitMs = state.backoffUntil - Date.now();
        if (waitMs > 0) return schedulePoll(waitMs);

        try {
            const data = await api('GET', '/me/player?additional_types=episode');
            applyPlayback(data);
        } catch (e) {
            if (e.status === 401) return;
            showMessage(e.status === 429 ? e.message : `Couldn't reach Spotify (${e.message}). Retrying…`);
        }
        schedulePoll();
    }

    function trackInfo(item) {
        if (item.type === 'episode') {
            const images = (item.images && item.images.length ? item.images : (item.show && item.show.images)) || [];
            return {
                id: item.id || item.uri,
                name: item.name,
                artist: item.show ? item.show.name : 'Podcast',
                album: item.show ? item.show.publisher : '',
                art: images[0] && images[0].url,
                durationMs: item.duration_ms,
                url: item.external_urls && item.external_urls.spotify,
            };
        }
        const images = (item.album && item.album.images) || [];
        return {
            id: item.id || item.uri,
            name: item.name,
            artist: (item.artists || []).map((a) => a.name).join(', '),
            album: item.album ? item.album.name : '',
            art: images[0] && images[0].url, // largest image comes first
            durationMs: item.duration_ms,
            url: item.external_urls && item.external_urls.spotify,
        };
    }

    function applyPlayback(data) {
        showMessage('');

        if (!data || !data.item) {
            state.isPlaying = false;
            if (!state.swapping) setSpinning(false);
            els.device.textContent = '';
            if (!state.trackId) {
                els.trackName.textContent = 'Nothing playing';
                els.artistName.textContent = 'Start a song in Spotify on any device';
                els.albumName.textContent = '';
            }
            return;
        }

        const info = trackInfo(data.item);
        state.isPlaying = Boolean(data.is_playing);
        state.progressMs = data.progress_ms || 0;
        state.durationMs = info.durationMs || 0;
        state.lastSync = performance.now();
        els.device.textContent = data.device ? `on ${data.device.name}` : '';

        if (info.id !== state.trackId) {
            state.trackId = info.id;
            swapRecord(info);
        } else if (!state.swapping) {
            setSpinning(state.isPlaying);
        }
    }

    function controlError(e) {
        if (e.status === 403) return 'Play / pause / skip from here needs Spotify Premium, or this device does not allow remote control.';
        if (e.status === 404) return 'No active Spotify device. Open Spotify and start playing something first.';
        return `Spotify didn't accept that (${e.message}).`;
    }

    async function togglePlay() {
        if (!state.connected) {
            // Demo mode before connecting: just spin the record.
            state.isPlaying = !state.isPlaying;
            setSpinning(state.isPlaying);
            return;
        }
        const wantPlaying = !state.isPlaying;
        const before = { isPlaying: state.isPlaying, progressMs: state.progressMs, lastSync: state.lastSync };

        // Update the turntable straight away so it feels instant.
        state.progressMs = currentProgress();
        state.lastSync = performance.now();
        state.isPlaying = wantPlaying;
        setSpinning(wantPlaying);

        try {
            await api('PUT', wantPlaying ? '/me/player/play' : '/me/player/pause');
            showMessage('');
        } catch (e) {
            Object.assign(state, before);
            setSpinning(state.isPlaying);
            showMessage(controlError(e));
        }
        schedulePoll(700);
    }

    async function skip(direction) {
        if (!state.connected) return;
        try {
            await api('POST', direction === 'next' ? '/me/player/next' : '/me/player/previous');
            showMessage('');
        } catch (e) {
            showMessage(controlError(e));
        }
        schedulePoll(600);
    }

    // ---------- Connected / disconnected screens ----------
    function showDisconnected(note) {
        state.connected = false;
        els.connectPanel.hidden = false;
        els.logoutBtn.hidden = true;
        els.embed.hidden = false;
        els.prevBtn.disabled = true;
        els.nextBtn.disabled = true;
        els.device.textContent = '';
        els.progressBar.style.width = '0%';
        els.elapsed.textContent = '0:00';
        els.duration.textContent = '0:00';

        const setup = CLIENT_ID
            ? 'Connect to put whatever you\'re playing on the turntable.'
            : 'To connect, add your Spotify Client ID to <code>config.js</code>.';
        els.hint.innerHTML = `${setup}<br>Redirect URI for your Spotify app: <code></code>`;
        els.hint.querySelector('code:last-child').textContent = REDIRECT_URI;
        showMessage(note || '');
    }

    function connect() {
        state.connected = true;
        els.connectPanel.hidden = true;
        els.logoutBtn.hidden = false;
        els.embed.hidden = true; // the real Spotify app does the playing now
        els.prevBtn.disabled = false;
        els.nextBtn.disabled = false;
        els.trackName.textContent = 'Checking what\'s playing…';
        poll();
    }

    function logout(note) {
        clearTimeout(state.pollTimer);
        tokens = null;
        store.remove('spotify_tokens');
        Object.assign(state, { isPlaying: false, trackId: null, progressMs: 0, durationMs: 0, swapping: false });
        state.swapCount++;
        els.holder.classList.remove('lift', 'drop', 'has-record');
        setSpinning(false);
        setText(null);
        setArt(null);
        setColors(null);
        showDisconnected(note);
    }

    // ---------- Wire up the buttons ----------
    els.playBtn.addEventListener('click', togglePlay);
    els.vinyl.addEventListener('click', togglePlay);
    els.prevBtn.addEventListener('click', () => skip('previous'));
    els.nextBtn.addEventListener('click', () => skip('next'));
    els.speedBtns.forEach((btn) => btn.addEventListener('click', () => setSpeed(Number(btn.dataset.speed))));
    els.loginBtn.addEventListener('click', login);
    els.logoutBtn.addEventListener('click', () => logout());
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden && state.connected) poll();
    });

    // ---------- Start ----------
    (async function start() {
        setSpeed(33);
        requestAnimationFrame(tick);
        loadTokens();
        const problem = await handleRedirect();
        if (tokens && !problem) connect();
        else showDisconnected(problem);
    })();
})();
