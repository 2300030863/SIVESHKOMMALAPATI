(function () {
    'use strict';

    const GOOGLE_CLIENT_ID = '263898657687-ji40cdrub0e49ghvkjqlgtklij2l4pfe.apps.googleusercontent.com';
    const RENDER_API_URL = 'https://siveshportfolobackend.onrender.com';
    const isLocalHost = (
        location.hostname === 'localhost' ||
        location.hostname === '127.0.0.1' ||
        /^192\.168\.\d+\.\d+$/.test(location.hostname) ||
        /^10\.\d+\.\d+\.\d+$/.test(location.hostname)
    );
    const API_BASE = isLocalHost ? `http://${location.hostname}:4000` : RENDER_API_URL;
    const SESSION_TOKEN_KEY = 'dot_session_token';
    const PREAUTH_TOKEN_KEY = 'dot_preauth_token';

    const state = {
        user: null,
        settings: {},
        summary: null,
        activeModule: 'projects',
        modifyMode: false,
        docFilter: { folderId: '', search: '', trash: false, favorite: false, page: 1 }
    };

    const $ = id => document.getElementById(id);
    const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

    function showAuthSection(sectionId) {
        $('dot-auth-shell').classList.remove('hidden');
        $('dot-unlocked-view').classList.add('hidden');
        ['dot-lock-view', 'dot-enroll-view', 'dot-verify-view'].forEach(id => {
            $(id).classList.toggle('hidden', id !== sectionId);
        });
    }

    function setPill(el, message, type) {
        el.classList.remove('hidden', 'error');
        if (type === 'error') el.classList.add('error');
        const icon = type === 'loading' ? 'fa-spinner fa-spin' : (type === 'error' ? 'fa-exclamation-circle' : 'fa-shield-alt');
        el.innerHTML = `<i class="fas ${icon}"></i><span>${esc(message)}</span>`;
    }

    async function apiFetch(path, options = {}) {
        const headers = { ...(options.headers || {}) };
        if (!(options.body instanceof FormData) && !headers['Content-Type']) {
            headers['Content-Type'] = 'application/json';
        }
        const st = sessionStorage.getItem(SESSION_TOKEN_KEY);
        const pt = sessionStorage.getItem(PREAUTH_TOKEN_KEY);
        if (st) headers['Authorization'] = `Bearer ${st}`;
        if (pt) headers['X-Dot-Preauth'] = pt;

        let res;
        try {
            res = await fetch(`${API_BASE}${path}`, { ...options, headers, credentials: 'include' });
        } catch {
            throw new Error(`Cannot reach auth server (${API_BASE}). Ensure backend is running and CORS allows ${location.origin}.`);
        }

        if (options.rawResponse) {
            if (!res.ok) throw new Error(`Request failed (${res.status})`);
            return res;
        }
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
        return data;
    }

    // ==================== THEME ====================
    const themeBtn = $('dot-theme-btn');
    const themeIcon = $('dot-theme-icon');
    if (localStorage.getItem('dot_theme') === 'dark') {
        document.body.classList.add('dark-mode');
        themeIcon?.classList.replace('fa-moon', 'fa-sun');
    }
    themeBtn?.addEventListener('click', () => {
        const isDark = document.body.classList.toggle('dark-mode');
        localStorage.setItem('dot_theme', isDark ? 'dark' : 'light');
        themeIcon.classList.toggle('fa-sun', isDark);
        themeIcon.classList.toggle('fa-moon', !isDark);
    });

    const modifyBtn = $('dot-modify-btn');
    function syncModifyUI() {
        document.body.classList.toggle('dot-modify-mode', state.modifyMode);
        if (!modifyBtn) return;
        if (state.modifyMode) {
            modifyBtn.classList.remove('btn-soft');
            modifyBtn.classList.add('btn-gold');
            modifyBtn.innerHTML = '<i class="fas fa-check"></i> Done Modifying';
        } else {
            modifyBtn.classList.remove('btn-gold');
            modifyBtn.classList.add('btn-soft');
            modifyBtn.innerHTML = '<i class="fas fa-pen"></i> Modify';
        }
    }
    modifyBtn?.addEventListener('click', () => {
        state.modifyMode = !state.modifyMode;
        syncModifyUI();
        if (state.user) openModule(state.activeModule);
    });
    syncModifyUI();

    // ==================== MODAL ====================
    function openModal(title, html) {
        $('dot-modal-title').innerHTML = title;
        $('dot-modal-body').innerHTML = html;
        $('dot-modal').classList.remove('hidden');
    }
    function closeModal() {
        $('dot-modal').classList.add('hidden');
        $('dot-modal-body').innerHTML = '';
    }
    $('dot-modal-close')?.addEventListener('click', closeModal);
    $('dot-modal')?.addEventListener('click', e => { if (e.target === $('dot-modal')) closeModal(); });

    // ==================== AUTHENTICATION FLOW ====================
    let tokenClient = null;
    let isAuthenticating = false;
    let autoTriggered = false;
    let lastAuthWasAuto = false;

    function showLocked(msg, type) {
        showAuthSection('dot-lock-view');
        $('dot-retry-btn').disabled = false;
        setPill($('dot-auth-status'), msg || 'Google Sign-In required.', type || 'info');
    }

    async function verifyGoogleWithServer(payload) {
        setPill($('dot-auth-status'), 'Verifying Google identity...', 'loading');
        try {
            const data = await apiFetch('/api/dot/google/verify', { method: 'POST', body: JSON.stringify(payload) });
            if (data.preauthToken) sessionStorage.setItem(PREAUTH_TOKEN_KEY, data.preauthToken);
            isAuthenticating = false;
            $('dot-retry-btn').disabled = false;

            if (data.totpEnabled) {
                $('dot-verify-status').classList.add('hidden');
                $('dot-verify-code').value = '';
                showAuthSection('dot-verify-view');
                $('dot-verify-code').focus();
            } else {
                const enroll = await apiFetch('/api/dot/totp/enroll', { method: 'POST' });
                $('dot-qr-img').src = enroll.qrCodeDataUrl;
                $('dot-manual-key').textContent = `Secret Key: ${enroll.manualEntryKey}`;
                $('dot-enroll-status').classList.add('hidden');
                $('dot-enroll-code').value = '';
                showAuthSection('dot-enroll-view');
                $('dot-enroll-code').focus();
            }
        } catch (err) {
            isAuthenticating = false;
            showLocked(err.message || 'Authentication failed.', 'error');
        }
    }

    function triggerGoogleAuth(isAuto) {
        if (!tokenClient || isAuthenticating) return;
        isAuthenticating = true;
        lastAuthWasAuto = Boolean(isAuto);
        $('dot-retry-btn').disabled = true;
        setPill($('dot-auth-status'), 'Waiting for Google Sign-In...', 'loading');
        try {
            tokenClient.requestAccessToken({ prompt: 'select_account' });
        } catch {
            isAuthenticating = false;
            showLocked('Could not open Google Sign-In. Click Continue with Google.', 'error');
        }
    }

    function initGoogleClient(shouldAutoTrigger) {
        if (window.google && google.accounts && google.accounts.oauth2) {
            tokenClient = google.accounts.oauth2.initTokenClient({
                client_id: GOOGLE_CLIENT_ID,
                scope: 'https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/userinfo.profile',
                callback: tr => {
                    if (tr && tr.access_token) verifyGoogleWithServer({ accessToken: tr.access_token });
                    else { isAuthenticating = false; showLocked('Google authentication did not complete.', 'error'); }
                },
                error_callback: err => {
                    isAuthenticating = false;
                    const t = err?.type || 'cancelled';
                    if (t === 'popup_blocked_by_browser' || t === 'popup_failed_to_open' || (lastAuthWasAuto && t === 'popup_closed')) {
                        showLocked(lastAuthWasAuto ? 'Click "Continue with Google" to sign in and unlock.' : 'Popup blocked. Allow popups and click Continue with Google.', lastAuthWasAuto ? 'info' : 'error');
                    } else if (t === 'popup_closed') {
                        showLocked('Sign-in was cancelled. Click Continue with Google to retry.', 'error');
                    } else {
                        showLocked(`Authentication error (${t}). Please retry.`, 'error');
                    }
                }
            });

            if (shouldAutoTrigger && !autoTriggered && google.accounts.id) {
                autoTriggered = true;
                try {
                    google.accounts.id.initialize({
                        client_id: GOOGLE_CLIENT_ID,
                        callback: res => { if (res?.credential) verifyGoogleWithServer({ idToken: res.credential }); }
                    });
                    google.accounts.id.prompt();
                } catch { }
            }
        } else {
            setTimeout(() => initGoogleClient(shouldAutoTrigger), 150);
        }
    }

    $('dot-enroll-form').addEventListener('submit', async e => {
        e.preventDefault();
        const btn = $('dot-enroll-submit');
        btn.disabled = true;
        setPill($('dot-enroll-status'), 'Verifying 6-digit code...', 'loading');
        try {
            const data = await apiFetch('/api/dot/totp/confirm', { method: 'POST', body: JSON.stringify({ code: $('dot-enroll-code').value.trim() }) });
            sessionStorage.removeItem(PREAUTH_TOKEN_KEY);
            if (data.sessionToken) sessionStorage.setItem(SESSION_TOKEN_KEY, data.sessionToken);
            await unlockDashboard(data.user);
        } catch (err) {
            setPill($('dot-enroll-status'), err.message, 'error');
        } finally { btn.disabled = false; }
    });

    $('dot-verify-form').addEventListener('submit', async e => {
        e.preventDefault();
        const btn = $('dot-verify-submit');
        btn.disabled = true;
        setPill($('dot-verify-status'), 'Verifying 6-digit code...', 'loading');
        try {
            const data = await apiFetch('/api/dot/totp/verify', { method: 'POST', body: JSON.stringify({ code: $('dot-verify-code').value.trim() }) });
            sessionStorage.removeItem(PREAUTH_TOKEN_KEY);
            if (data.sessionToken) sessionStorage.setItem(SESSION_TOKEN_KEY, data.sessionToken);
            await unlockDashboard(data.user);
        } catch (err) {
            setPill($('dot-verify-status'), err.message, 'error');
        } finally { btn.disabled = false; }
    });

    $('dot-retry-btn').addEventListener('click', () => {
        if (!tokenClient) { initGoogleClient(true); return; }
        triggerGoogleAuth(false);
    });

    $('dot-logout-btn').addEventListener('click', async () => {
        try { await apiFetch('/api/dot/logout', { method: 'POST' }); } catch { }
        sessionStorage.removeItem(SESSION_TOKEN_KEY);
        sessionStorage.removeItem(PREAUTH_TOKEN_KEY);
        if (window.google?.accounts?.id) google.accounts.id.disableAutoSelect();
        showLocked('Signed out. Authenticate with Google + Authenticator to unlock again.', 'info');
    });

    // ==================== DASHBOARD BOOT & SUMMARY ====================
    async function unlockDashboard(user) {
        state.user = user;
        $('dot-auth-shell').classList.add('hidden');
        $('dot-unlocked-view').classList.remove('hidden');

        const firstName = (user.name || 'Sivesh').split(' ')[0];
        $('dot-welcome-name').textContent = `Welcome back, ${firstName}! 👋`;
        $('dot-welcome-email').textContent = `${user.email} • Keep going towards your goals!`;
        $('dot-current-date').textContent = new Date().toLocaleDateString('en-US', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' });
        if (user.picture) {
            $('dot-user-avatar').src = user.picture;
            $('dot-user-avatar').onerror = () => { $('dot-user-avatar').src = 'assets/images/sivesh.jpg'; };
        }

        await refreshSummary();
        await loadQuickLinksBar();
        await openModule(state.activeModule);
    }

    async function refreshSummary() {
        try {
            const data = await apiFetch('/api/dot/dashboard/summary');
            state.summary = data;
            state.settings = data.settings || {};
            $('stat-docs').textContent = data.stats.totalDocuments;
            $('stat-tasks').textContent = data.stats.tasksToday;
            $('stat-jobs').textContent = data.stats.jobApplications;
            $('stat-dsa').textContent = data.stats.codingProblems;
            if (state.settings.quote) $('dot-quote-text').textContent = `"${state.settings.quote}"`;

            $('recent-activity-list').innerHTML = data.activities.length
                ? data.activities.map(a => `<div class="timeline-row"><span class="timeline-dot"></span><div><strong>${esc(a.action_type)}</strong> &mdash; ${esc(a.description)} <span style="color:var(--dot-text-muted); font-size:0.76rem;">(${new Date(a.created_at).toLocaleString()})</span></div></div>`).join('')
                : '<p class="hub-desc">No recent activity yet.</p>';

            $('upcoming-events-list').innerHTML = data.upcomingEvents.length
                ? data.upcomingEvents.map(ev => {
                    const d = new Date(ev.event_date);
                    const day = String(d.getDate()).padStart(2, '0');
                    const mon = d.toLocaleString('en-US', { month: 'short' });
                    return `<div class="timeline-row" style="justify-content:space-between;">
                        <div style="display:flex; align-items:center; gap:0.75rem;">
                            <div class="date-chip"><div>${day}</div><div>${mon}</div></div>
                            <div><strong>${esc(ev.title)}</strong><div class="hub-desc">${esc(ev.event_type)}${ev.details ? ' • ' + esc(ev.details) : ''}</div></div>
                        </div>
                        ${ev.source === 'event' ? `<button class="btn btn-sm btn-danger modify-only" onclick="window._dotDelEvent(${ev.id})"><i class="fas fa-trash"></i></button>` : ''}
                    </div>`;
                }).join('')
                : '<p class="hub-desc">No upcoming events scheduled.</p>';
        } catch (err) {
            console.error(err);
        }
    }

    async function loadQuickLinksBar() {
        try {
            const { links } = await apiFetch('/api/dot/links');
            $('quick-links-bar').innerHTML = links.slice(0, 8).map(l => `
                <a href="${esc(l.url)}" target="_blank" rel="noopener noreferrer" class="mini-link">
                    <i class="${esc(l.icon_class || 'fas fa-link')}"></i>
                    <span>${esc(l.title)}</span>
                </a>
            `).join('');
        } catch { }
    }

    window._dotDelEvent = async id => {
        await apiFetch(`/api/dot/events/${id}`, { method: 'DELETE' });
        refreshSummary();
    };

    $('refresh-summary-btn')?.addEventListener('click', refreshSummary);
    $('export-backup-btn')?.addEventListener('click', async () => {
        const res = await apiFetch('/api/dot/backup/export', { rawResponse: true });
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `dot-backup-${new Date().toISOString().slice(0, 10)}.json`;
        a.click();
        URL.revokeObjectURL(url);
    });

    // ==================== MODULE ROUTER ====================
    document.querySelectorAll('[data-module], [data-module-open]').forEach(el => {
        el.addEventListener('click', () => {
            const mod = el.getAttribute('data-module') || el.getAttribute('data-module-open');
            openModule(mod);
            $('dot-workspace').scrollIntoView({ behavior: 'smooth', block: 'start' });
        });
    });

    async function openModule(mod) {
        state.activeModule = mod;
        document.querySelectorAll('.hub-card').forEach(c => c.classList.toggle('active', c.getAttribute('data-module') === mod));
        $('workspace-actions').innerHTML = '';
        $('workspace-body').innerHTML = '<p class="hub-desc"><i class="fas fa-spinner fa-spin"></i> Loading...</p>';

        const handlers = {
            projects: renderProjects,
            portfolio: renderPortfolio,
            placements: renderPlacements,
            documents: renderDocuments,
            dsa: renderDsa,
            academics: renderAcademics,
            'notes-tasks': renderNotesTasks,
            finance: renderFinance,
            timetable: renderTimetable,
            security: renderSecurity,
            links: renderLinks
        };
        if (handlers[mod]) await handlers[mod]();
    }

    // ==================== 1. LIVE PROJECTS ====================
    function renderProjects() {
        $('workspace-title').innerHTML = '<i class="fas fa-rocket" style="color:var(--dot-gold);"></i> Live Projects';
        $('workspace-body').innerHTML = `
            <div class="hub-grid">
                <div class="card" style="background:var(--dot-card-tint);">
                    <div style="display:flex; align-items:center; gap:0.85rem; margin-bottom:0.75rem;">
                        <div class="hub-icon"><i class="fas fa-shield-alt"></i></div>
                        <div><h3>DocQevrilo &mdash; Secure Document Vault &amp; Private Cloud Sharing</h3><span class="badge badge-success">Live &amp; Featured</span></div>
                    </div>
                    <p class="hub-desc" style="margin-bottom:0.9rem;">Cloud-based document management platform with React, Node.js, TiDB Cloud, Backblaze B2, and OTP recovery.</p>
                    <div style="display:flex; gap:0.5rem; flex-wrap:wrap;">
                        <a href="https://docqevrilo.vercel.app/" target="_blank" rel="noopener noreferrer" class="btn btn-sm btn-gold"><i class="fas fa-external-link-alt"></i> Open Project</a>
                        <a href="https://github.com/2300030863" target="_blank" rel="noopener noreferrer" class="btn btn-sm"><i class="fab fa-github"></i> GitHub</a>
                    </div>
                </div>
                <div class="card" style="background:var(--dot-card-tint);">
                    <div style="display:flex; align-items:center; gap:0.85rem; margin-bottom:0.75rem;">
                        <div class="hub-icon"><i class="fas fa-wallet"></i></div>
                        <div><h3>ExpenseTracker &mdash; Personal &amp; Team Financial Intelligence</h3><span class="badge badge-success">Live</span></div>
                    </div>
                    <p class="hub-desc" style="margin-bottom:0.9rem;">Full-stack expense tracking application built with Java, Spring Boot, React, and MySQL.</p>
                    <div style="display:flex; gap:0.5rem; flex-wrap:wrap;">
                        <a href="https://experiencetracker.vercel.app/" target="_blank" rel="noopener noreferrer" class="btn btn-sm btn-gold"><i class="fas fa-external-link-alt"></i> Open Project</a>
                        <a href="https://github.com/2300030863/Expense-Tracker-Fullstack-Using-Spring-Boot.git" target="_blank" rel="noopener noreferrer" class="btn btn-sm"><i class="fab fa-github"></i> GitHub Repo</a>
                    </div>
                </div>
            </div>`;
    }

    // ==================== 2. PROFILES & PORTFOLIO ====================
    function renderPortfolio() {
        const s = state.settings || {};
        $('workspace-title').innerHTML = '<i class="fas fa-user-tie" style="color:var(--dot-gold);"></i> Profiles &amp; Portfolio';
        $('workspace-actions').innerHTML = `<button class="btn btn-sm btn-gold modify-only" id="edit-portfolio-btn"><i class="fas fa-edit"></i> Edit in Settings</button>`;
        $('edit-portfolio-btn').onclick = openSettingsModal;
        $('workspace-body').innerHTML = `
            <div class="hub-grid">
                <a href="${esc(s.github_url || 'https://github.com/2300030863')}" target="_blank" rel="noopener noreferrer" class="item-row" style="text-decoration:none; color:inherit;">
                    <div><strong><i class="fab fa-github" style="color:var(--dot-gold);"></i> GitHub</strong><div class="hub-desc">${esc(s.github_url)}</div></div><i class="fas fa-external-link-alt"></i>
                </a>
                <a href="${esc(s.linkedin_url || 'https://www.linkedin.com/in/sivesh-kommalapati')}" target="_blank" rel="noopener noreferrer" class="item-row" style="text-decoration:none; color:inherit;">
                    <div><strong><i class="fab fa-linkedin" style="color:var(--dot-gold);"></i> LinkedIn</strong><div class="hub-desc">${esc(s.linkedin_url)}</div></div><i class="fas fa-external-link-alt"></i>
                </a>
                <a href="${esc(s.portfolio_url || 'index.html')}" target="_blank" rel="noopener noreferrer" class="item-row" style="text-decoration:none; color:inherit;">
                    <div><strong><i class="fas fa-globe" style="color:var(--dot-gold);"></i> Portfolio Website</strong><div class="hub-desc">${esc(s.portfolio_url)}</div></div><i class="fas fa-external-link-alt"></i>
                </a>
                <a href="${esc(s.resume_url || 'index.html#resume')}" target="_blank" rel="noopener noreferrer" class="item-row" style="text-decoration:none; color:inherit;">
                    <div><strong><i class="fas fa-file-alt" style="color:var(--dot-gold);"></i> Resume</strong><div class="hub-desc">View or download current resume</div></div><i class="fas fa-external-link-alt"></i>
                </a>
            </div>
            <div class="list-stack" style="margin-top:1rem;">
                <div class="item-row"><div><strong>Certifications:</strong> <span class="hub-desc">Microsoft AZ-900, Azure AI Engineer, Oracle OCI Architect, Automation Anywhere, Wipro TalentNext</span></div><a href="index.html#certifications" class="btn btn-sm">View</a></div>
                <div class="item-row"><div><strong>Technical Skills:</strong> <span class="hub-desc">${esc(s.skills_summary || '')}</span></div></div>
                <div class="item-row"><div><strong>Internship Experience:</strong> <span class="hub-desc">${esc(s.internship_summary || '')}</span></div></div>
            </div>`;
    }

    // ==================== 3. CAREER & PLACEMENTS ====================
    async function renderPlacements() {
        $('workspace-title').innerHTML = '<i class="fas fa-briefcase" style="color:var(--dot-gold);"></i> Career &amp; Placements';
        $('workspace-actions').innerHTML = `<button class="btn btn-sm btn-gold modify-only" id="add-placement-btn"><i class="fas fa-plus"></i> Add Application</button>`;
        const { placements } = await apiFetch('/api/dot/placements');
        const statuses = ['All', 'Interested', 'Applied', 'Assessment', 'Interview', 'Selected', 'Rejected'];
        const counts = statuses.slice(1).map(st => `${st}: ${placements.filter(p => p.status === st).length}`).join(' • ');

        $('workspace-body').innerHTML = `
            <div style="display:flex; gap:0.65rem; flex-wrap:wrap; margin-bottom:0.9rem; align-items:center;">
                <input id="pl-search" class="input" style="max-width:240px;" placeholder="Search company or role...">
                <select id="pl-filter" class="select" style="max-width:170px;">${statuses.map(s => `<option value="${s}">${s}</option>`).join('')}</select>
                <span class="hub-desc">${esc(counts)}</span>
            </div>
            <div id="pl-list" class="list-stack"></div>`;

        function drawList() {
            const q = $('pl-search').value.toLowerCase();
            const f = $('pl-filter').value;
            const filtered = placements.filter(p => (f === 'All' || p.status === f) && (`${p.company} ${p.role}`.toLowerCase().includes(q)));
            $('pl-list').innerHTML = filtered.length ? filtered.map(p => `
                <div class="item-row">
                    <div>
                        <strong>${esc(p.company)}</strong> &mdash; ${esc(p.role)}
                        <span class="badge ${p.status === 'Selected' ? 'badge-success' : (p.status === 'Rejected' ? 'badge-danger' : '')}">${esc(p.status)}</span>
                        <div class="hub-desc">
                            ${p.package_ctc ? `CTC: ${esc(p.package_ctc)} • ` : ''}
                            ${p.interview_date ? `Interview: ${String(p.interview_date).slice(0, 10)} • ` : ''}
                            ${p.deadline_date ? `Deadline: ${String(p.deadline_date).slice(0, 10)}` : ''}
                        </div>
                        ${p.notes ? `<div class="hub-desc" style="margin-top:0.2rem;">${esc(p.notes)}</div>` : ''}
                    </div>
                    <div style="display:flex; gap:0.4rem; flex-wrap:wrap;">
                        ${p.job_url ? `<a href="${esc(p.job_url)}" target="_blank" rel="noopener noreferrer" class="btn btn-sm"><i class="fas fa-external-link-alt"></i></a>` : ''}
                        <select class="select modify-only" style="width:auto; padding:0.35rem 0.5rem;" onchange="window._dotPlStatus(${p.id}, this.value)">
                            ${statuses.slice(1).map(st => `<option value="${st}" ${p.status === st ? 'selected' : ''}>${st}</option>`).join('')}
                        </select>
                        <button class="btn btn-sm btn-danger modify-only" onclick="window._dotPlDel(${p.id})"><i class="fas fa-trash"></i></button>
                    </div>
                </div>`).join('') : '<p class="hub-desc">No applications found. Click "Add Application" to track one.</p>';
        }
        $('pl-search').oninput = drawList;
        $('pl-filter').onchange = drawList;
        drawList();

        window._dotPlStatus = async (id, status) => { await apiFetch(`/api/dot/placements/${id}`, { method: 'PATCH', body: JSON.stringify({ status }) }); refreshSummary(); renderPlacements(); };
        window._dotPlDel = async id => { await apiFetch(`/api/dot/placements/${id}`, { method: 'DELETE' }); refreshSummary(); renderPlacements(); };
        $('add-placement-btn').onclick = () => openModal('Add Placement Application', `
            <form id="pl-form" class="list-stack">
                <input class="input" name="company" placeholder="Company Name *" required>
                <input class="input" name="role" placeholder="Job Role *" required>
                <input class="input" name="job_url" placeholder="Job URL (https://...)">
                <input class="input" name="package_ctc" placeholder="Package / CTC (e.g. 12 LPA)">
                <div class="form-grid">
                    <div><label class="hub-desc">Applied Date</label><input type="date" class="input" name="applied_date"></div>
                    <div><label class="hub-desc">Deadline</label><input type="date" class="input" name="deadline_date"></div>
                    <div><label class="hub-desc">Assessment Date</label><input type="date" class="input" name="assessment_date"></div>
                    <div><label class="hub-desc">Interview Date</label><input type="date" class="input" name="interview_date"></div>
                </div>
                <select class="select" name="status">${statuses.slice(1).map(s => `<option>${s}</option>`).join('')}</select>
                <textarea class="textarea" name="notes" placeholder="Interview notes / preparation details"></textarea>
                <button class="btn btn-gold" type="submit">Save Application</button>
            </form>`, $('dot-modal-body'));
        setTimeout(() => {
            const f = $('pl-form');
            if (f) f.onsubmit = async e => {
                e.preventDefault();
                const body = Object.fromEntries(new FormData(f).entries());
                await apiFetch('/api/dot/placements', { method: 'POST', body: JSON.stringify(body) });
                closeModal(); refreshSummary(); renderPlacements();
            };
        }, 20);
    }

    // ==================== 4. PERSONAL DOCUMENT VAULT ====================
    async function renderDocuments() {
        $('workspace-title').innerHTML = '<i class="fas fa-folder-open" style="color:var(--dot-gold);"></i> Personal Document Vault';
        $('workspace-actions').innerHTML = `
            <button class="btn btn-sm btn-gold modify-only" id="doc-upload-btn"><i class="fas fa-upload"></i> Upload File</button>
            <button class="btn btn-sm btn-soft modify-only" id="doc-new-folder-btn"><i class="fas fa-folder-plus"></i> New Folder</button>
            <button class="btn btn-sm modify-only" id="doc-trash-toggle">${state.docFilter.trash ? 'View Active' : '<i class="fas fa-trash-restore"></i> Recycle Bin'}</button>`;

        const [{ folders }, docRes] = await Promise.all([
            apiFetch('/api/dot/folders'),
            apiFetch(`/api/dot/documents?trash=${state.docFilter.trash}&favorite=${state.docFilter.favorite}&folderId=${state.docFilter.folderId}&search=${encodeURIComponent(state.docFilter.search)}&page=${state.docFilter.page}`)
        ]);

        const fmtSize = b => b < 1024 ? `${b} B` : (b < 1048576 ? `${(b / 1024).toFixed(1)} KB` : `${(b / 1048576).toFixed(2)} MB`);

        $('workspace-body').innerHTML = `
            <div style="display:flex; gap:0.5rem; flex-wrap:wrap; margin-bottom:0.9rem;">
                <input id="doc-search" class="input" style="max-width:240px;" value="${esc(state.docFilter.search)}" placeholder="Search documents or tags...">
                <select id="doc-folder-select" class="select" style="max-width:200px;">
                    <option value="">All Folders</option>
                    ${folders.map(f => `<option value="${f.id}" ${String(state.docFilter.folderId) === String(f.id) ? 'selected' : ''}>${esc(f.name)}</option>`).join('')}
                </select>
                <button class="btn btn-sm ${state.docFilter.favorite ? 'btn-gold' : ''}" id="doc-fav-toggle"><i class="fas fa-star"></i> Favourites</button>
            </div>
            <div class="list-stack">
                ${docRes.documents.length ? docRes.documents.map(d => `
                    <div class="item-row">
                        <div>
                            <strong>${d.is_favorite ? '<i class="fas fa-star" style="color:var(--dot-gold);"></i> ' : ''}${esc(d.name)}</strong>
                            ${d.folder_name ? `<span class="badge">${esc(d.folder_name)}</span>` : ''}
                            ${d.tags ? `<span class="badge">${esc(d.tags)}</span>` : ''}
                            <div class="hub-desc">${fmtSize(d.size_bytes)} &bull; ${new Date(d.created_at).toLocaleDateString()}</div>
                        </div>
                        <div style="display:flex; gap:0.35rem; flex-wrap:wrap;">
                            ${!d.is_deleted ? `
                                <button class="btn btn-sm modify-only" onclick="window._dotDocFav(${d.id}, ${!d.is_favorite})" title="Favourite"><i class="fas fa-star"></i></button>
                                <button class="btn btn-sm" onclick="window._dotDocPreview(${d.id}, '${esc(d.mime_type)}', '${esc(d.name)}')" title="Preview"><i class="fas fa-eye"></i></button>
                                <button class="btn btn-sm" onclick="window._dotDocDownload(${d.id}, '${esc(d.original_name)}')" title="Download"><i class="fas fa-download"></i></button>
                                <button class="btn btn-sm modify-only" onclick="window._dotDocRename(${d.id}, '${esc(d.name)}', '${esc(d.tags)}')" title="Rename / Edit"><i class="fas fa-edit"></i></button>
                                <button class="btn btn-sm btn-danger modify-only" onclick="window._dotDocDelete(${d.id}, false)" title="Move to Recycle Bin"><i class="fas fa-trash"></i></button>
                            ` : `
                                <button class="btn btn-sm btn-soft modify-only" onclick="window._dotDocRestore(${d.id})"><i class="fas fa-undo"></i> Restore</button>
                                <button class="btn btn-sm btn-danger modify-only" onclick="window._dotDocDelete(${d.id}, true)">Delete Forever</button>
                            `}
                        </div>
                    </div>`).join('') : '<p class="hub-desc">No documents here yet. Upload PDF, DOCX, XLSX, PPTX, JPG, PNG, TXT or MD files.</p>'}
            </div>`;

        $('doc-upload-btn').onclick = () => openUploadModal(folders);
        $('doc-new-folder-btn').onclick = async () => {
            const name = prompt('New folder name:');
            if (name?.trim()) { await apiFetch('/api/dot/folders', { method: 'POST', body: JSON.stringify({ name: name.trim() }) }); renderDocuments(); }
        };
        $('doc-trash-toggle').onclick = () => { state.docFilter.trash = !state.docFilter.trash; renderDocuments(); };
        $('doc-fav-toggle').onclick = () => { state.docFilter.favorite = !state.docFilter.favorite; renderDocuments(); };
        $('doc-folder-select').onchange = e => { state.docFilter.folderId = e.target.value; renderDocuments(); };
        $('doc-search').oninput = e => { state.docFilter.search = e.target.value; };
        $('doc-search').onkeydown = e => { if (e.key === 'Enter') renderDocuments(); };

        window._dotDocFav = async (id, is_favorite) => { await apiFetch(`/api/dot/documents/${id}`, { method: 'PATCH', body: JSON.stringify({ is_favorite }) }); renderDocuments(); };
        window._dotDocDelete = async (id, perm) => { await apiFetch(`/api/dot/documents/${id}?permanent=${perm}`, { method: 'DELETE' }); refreshSummary(); renderDocuments(); };
        window._dotDocRestore = async id => { await apiFetch(`/api/dot/documents/${id}/restore`, { method: 'POST' }); refreshSummary(); renderDocuments(); };
        window._dotDocDownload = async (id, fname) => {
            const res = await apiFetch(`/api/dot/documents/${id}/download`, { rawResponse: true });
            const url = URL.createObjectURL(await res.blob());
            const a = document.createElement('a'); a.href = url; a.download = fname; a.click(); URL.revokeObjectURL(url);
        };
        window._dotDocPreview = async (id, mime, title) => {
            const res = await apiFetch(`/api/dot/documents/${id}/preview`, { rawResponse: true });
            const blob = await res.blob();
            const url = URL.createObjectURL(blob);
            if (mime.startsWith('image/')) openModal(`Preview: ${esc(title)}`, `<img src="${url}" style="max-width:100%; border-radius:12px;">`);
            else if (mime === 'application/pdf') openModal(`Preview: ${esc(title)}`, `<iframe src="${url}" style="width:100%; height:65vh; border:none; border-radius:12px;"></iframe>`);
            else if (mime.startsWith('text/')) { const txt = await blob.text(); openModal(`Edit: ${esc(title)}`, `<textarea id="doc-txt-edit" class="textarea" style="min-height:260px;">${esc(txt)}</textarea><button class="btn btn-gold" style="margin-top:0.75rem;" onclick="window._dotSaveDocTxt(${id})">Save Content</button>`); }
            else openModal(`Preview: ${esc(title)}`, `<p class="hub-desc">Inline preview is supported for PDF, images, and text files. Use Download to open this file.</p>`);
        };
        window._dotSaveDocTxt = async id => { await apiFetch(`/api/dot/documents/${id}`, { method: 'PATCH', body: JSON.stringify({ text_content: $('doc-txt-edit').value }) }); closeModal(); renderDocuments(); };
        window._dotDocRename = async (id, oldName, oldTags) => {
            const name = prompt('Document name:', oldName);
            if (name === null) return;
            const tags = prompt('Tags (comma-separated):', oldTags || '');
            await apiFetch(`/api/dot/documents/${id}`, { method: 'PATCH', body: JSON.stringify({ name, tags }) });
            renderDocuments();
        };
    }

    async function openUploadModal(folders) {
        if (!folders) { const r = await apiFetch('/api/dot/folders'); folders = r.folders; }
        openModal('Upload Private Document', `
            <form id="doc-up-form" class="list-stack">
                <input type="file" name="file" class="input" required accept=".pdf,.docx,.xlsx,.pptx,.jpg,.jpeg,.png,.txt,.md">
                <input type="text" name="name" class="input" placeholder="Display Name (optional)">
                <select name="folder_id" class="select">
                    <option value="">No Folder</option>
                    ${folders.map(f => `<option value="${f.id}">${esc(f.name)}</option>`).join('')}
                </select>
                <input type="text" name="tags" class="input" placeholder="Tags (e.g. resume, semester-6)">
                <button type="submit" class="btn btn-gold">Upload Securely</button>
            </form>`);
        setTimeout(() => {
            $('doc-up-form').onsubmit = async e => {
                e.preventDefault();
                await apiFetch('/api/dot/documents/upload', { method: 'POST', body: new FormData($('doc-up-form')) });
                closeModal(); refreshSummary();
                if (state.activeModule === 'documents') renderDocuments();
            };
        }, 20);
    }

    // ==================== 5. DSA & CODING TRACKER ====================
    async function renderDsa() {
        $('workspace-title').innerHTML = '<i class="fas fa-graduation-cap" style="color:var(--dot-gold);"></i> DSA &amp; Coding Tracker';
        $('workspace-actions').innerHTML = `<button class="btn btn-sm btn-gold modify-only" id="add-dsa-btn"><i class="fas fa-plus"></i> Add Problem</button>`;
        const { problems } = await apiFetch('/api/dot/dsa');

        const topics = {};
        problems.forEach(p => { topics[p.topic] = (topics[p.topic] || 0) + (p.status === 'Solved' ? 1 : 0); });
        const last7 = [...Array(7)].map((_, i) => {
            const d = new Date(Date.now() - (6 - i) * 86400000).toISOString().slice(0, 10);
            const count = problems.filter(p => String(p.solved_at || p.created_at).slice(0, 10) === d).length;
            return { label: d.slice(5), count };
        });
        const maxBar = Math.max(1, ...last7.map(x => x.count));

        $('workspace-body').innerHTML = `
            <div class="hub-grid" style="margin-bottom:1rem;">
                <div class="card" style="background:var(--dot-card-tint);">
                    <h4>7-Day Coding Activity</h4>
                    <div class="chart-bars">${last7.map(x => `<div class="chart-col"><div class="chart-bar" style="height:${Math.max(6, (x.count / maxBar) * 90)}px;" title="${x.count} problems"></div><span class="hub-desc">${x.label}</span></div>`).join('')}</div>
                </div>
                <div class="card" style="background:var(--dot-card-tint);">
                    <h4>Topic Progress &amp; Platforms</h4>
                    <div class="list-stack" style="margin:0.5rem 0;">
                        ${Object.entries(topics).slice(0, 4).map(([t, c]) => `<div><div style="display:flex;justify-content:space-between;font-size:0.8rem;"><span>${esc(t)}</span><strong>${c} solved</strong></div><div class="bar-track"><div class="bar-fill" style="width:${Math.min(100, c * 10)}%;"></div></div></div>`).join('') || '<p class="hub-desc">Log problems to see topic progress.</p>'}
                    </div>
                    <div style="display:flex; gap:0.5rem; margin-top:0.5rem;">
                        <a href="${esc(state.settings.leetcode_url || 'https://leetcode.com/')}" target="_blank" rel="noopener noreferrer" class="btn btn-sm">LeetCode</a>
                        <a href="${esc(state.settings.hackerrank_url || 'https://www.hackerrank.com/')}" target="_blank" rel="noopener noreferrer" class="btn btn-sm">HackerRank</a>
                    </div>
                </div>
            </div>
            <div class="list-stack">
                ${problems.length ? problems.map(p => `
                    <div class="item-row">
                        <div>
                            <strong>${esc(p.title)}</strong> <span class="badge">${esc(p.language)}</span> <span class="badge">${esc(p.topic)}</span> <span class="badge">${esc(p.difficulty)}</span>
                            <div class="hub-desc">${esc(p.platform)} &bull; Status: ${esc(p.status)}${p.reminder_date ? ` &bull; Revise: ${String(p.reminder_date).slice(0, 10)}` : ''}</div>
                        </div>
                        <div style="display:flex; gap:0.4rem;">
                            ${p.problem_url ? `<a href="${esc(p.problem_url)}" target="_blank" rel="noopener noreferrer" class="btn btn-sm"><i class="fas fa-external-link-alt"></i></a>` : ''}
                            <button class="btn btn-sm btn-danger modify-only" onclick="window._dotDsaDel(${p.id})"><i class="fas fa-trash"></i></button>
                        </div>
                    </div>`).join('') : '<p class="hub-desc">No coding problems logged yet.</p>'}
            </div>`;

        window._dotDsaDel = async id => { await apiFetch(`/api/dot/dsa/${id}`, { method: 'DELETE' }); refreshSummary(); renderDsa(); };
        $('add-dsa-btn').onclick = () => openModal('Log Coding Problem', `
            <form id="dsa-form" class="list-stack">
                <input class="input" name="title" placeholder="Problem Title *" required>
                <div class="form-grid">
                    <select class="select" name="language"><option>Java</option><option>C</option><option>Python</option><option>C++</option><option>JavaScript</option></select>
                    <input class="input" name="topic" placeholder="Topic (e.g. Trees, DP)" value="Arrays">
                    <select class="select" name="difficulty"><option>Easy</option><option selected>Medium</option><option>Hard</option></select>
                    <select class="select" name="platform"><option>LeetCode</option><option>HackerRank</option><option>Other</option></select>
                </div>
                <input class="input" name="problem_url" placeholder="Problem URL">
                <div class="form-grid">
                    <select class="select" name="status"><option>Solved</option><option>Revision</option><option>Todo</option></select>
                    <input type="date" class="input" name="reminder_date" title="Revision reminder">
                </div>
                <button class="btn btn-gold" type="submit">Save Problem</button>
            </form>`);
        setTimeout(() => {
            $('dsa-form').onsubmit = async e => {
                e.preventDefault();
                await apiFetch('/api/dot/dsa', { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData($('dsa-form')).entries())) });
                closeModal(); refreshSummary(); renderDsa();
            };
        }, 20);
    }

    // ==================== 6. ACADEMICS ====================
    async function renderAcademics() {
        $('workspace-title').innerHTML = '<i class="fas fa-book-open" style="color:var(--dot-gold);"></i> Academic Management';
        $('workspace-actions').innerHTML = `<button class="btn btn-sm btn-gold modify-only" id="add-acad-btn"><i class="fas fa-plus"></i> Add Record</button>`;
        const { records } = await apiFetch('/api/dot/academics');
        $('workspace-body').innerHTML = `
            <div class="item-row" style="margin-bottom:0.9rem;">
                <div><strong>Overall CGPA:</strong> <span class="badge">${esc(state.settings.cgpa || '9.0 / 10.0')}</span></div>
                <button class="btn btn-sm btn-soft modify-only" onclick="window._dotOpenSettings()">Update CGPA</button>
            </div>
            <div class="list-stack">
                ${records.length ? records.map(r => {
                    const pct = r.attendance_total > 0 ? Math.round((r.attendance_attended / r.attendance_total) * 100) : null;
                    return `<div class="item-row">
                        <div>
                            <span class="badge">${esc(r.record_type)}</span> <strong>${esc(r.title)}</strong>
                            <div class="hub-desc">
                                ${r.semester ? `${esc(r.semester)} • ` : ''}${r.gpa_or_score ? `Score/GPA: ${esc(r.gpa_or_score)} • ` : ''}
                                ${pct !== null ? `Attendance: ${r.attendance_attended}/${r.attendance_total} (${pct}%) • ` : ''}
                                ${r.due_date ? `Date: ${String(r.due_date).slice(0, 10)}` : ''}
                            </div>
                        </div>
                        <div class="modify-only" style="display:flex; gap:0.35rem;">
                            ${r.record_type === 'subject' ? `<button class="btn btn-sm" onclick="window._dotAtt(${r.id}, ${r.attendance_attended + 1}, ${r.attendance_total + 1})">+Present</button><button class="btn btn-sm" onclick="window._dotAtt(${r.id}, ${r.attendance_attended}, ${r.attendance_total + 1})">+Absent</button>` : ''}
                            <button class="btn btn-sm btn-danger" onclick="window._dotAcadDel(${r.id})"><i class="fas fa-trash"></i></button>
                        </div>
                    </div>`;
                }).join('') : '<p class="hub-desc">No academic records yet. Add subjects, semester GPAs, exams, or assignments.</p>'}
            </div>`;
        window._dotAtt = async (id, attendance_attended, attendance_total) => { await apiFetch(`/api/dot/academics/${id}`, { method: 'PATCH', body: JSON.stringify({ attendance_attended, attendance_total }) }); renderAcademics(); };
        window._dotAcadDel = async id => { await apiFetch(`/api/dot/academics/${id}`, { method: 'DELETE' }); renderAcademics(); };
        $('add-acad-btn').onclick = () => openModal('Add Academic Record', `
            <form id="acad-form" class="list-stack">
                <select class="select" name="record_type"><option value="subject">Subject &amp; Attendance</option><option value="semester">Semester GPA</option><option value="exam">Exam Timetable</option><option value="assignment">Assignment Deadline</option></select>
                <input class="input" name="title" placeholder="Subject / Exam / Semester Name *" required>
                <div class="form-grid">
                    <input class="input" name="semester" placeholder="Semester (e.g. Sem 6)">
                    <input class="input" name="gpa_or_score" placeholder="GPA / Grade / Score">
                    <input type="number" class="input" name="attendance_attended" placeholder="Classes Attended" value="0">
                    <input type="number" class="input" name="attendance_total" placeholder="Total Classes" value="0">
                </div>
                <input type="date" class="input" name="due_date">
                <button class="btn btn-gold" type="submit">Save Record</button>
            </form>`);
        setTimeout(() => {
            $('acad-form').onsubmit = async e => {
                e.preventDefault();
                await apiFetch('/api/dot/academics', { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData($('acad-form')).entries())) });
                closeModal(); renderAcademics();
            };
        }, 20);
    }

    // ==================== 7. NOTES & TASKS ====================
    async function renderNotesTasks() {
        $('workspace-title').innerHTML = '<i class="fas fa-edit" style="color:var(--dot-gold);"></i> Notes &amp; Tasks';
        $('workspace-actions').innerHTML = `
            <button class="btn btn-sm btn-gold modify-only" id="nt-add-task"><i class="fas fa-plus"></i> New Task</button>
            <button class="btn btn-sm btn-soft modify-only" id="nt-add-note"><i class="fas fa-sticky-note"></i> New Note</button>`;
        const [{ notes }, { tasks }] = await Promise.all([apiFetch('/api/dot/notes'), apiFetch('/api/dot/tasks')]);
        const today = new Date().toISOString().slice(0, 10);

        $('workspace-body').innerHTML = `
            <div class="hub-grid">
                <div>
                    <h4 style="margin-bottom:0.65rem;">Tasks (${tasks.filter(t => t.status === 'Pending').length} Pending)</h4>
                    <div class="list-stack">
                        ${tasks.length ? tasks.map(t => {
                            const overdue = t.status === 'Pending' && t.due_date && String(t.due_date).slice(0, 10) < today;
                            return `<div class="item-row">
                                <div>
                                    <label style="display:flex; align-items:center; gap:0.5rem; cursor:pointer;">
                                        <input type="checkbox" class="modify-only" ${t.status === 'Completed' ? 'checked' : ''} onchange="window._dotTaskToggle(${t.id}, this.checked)">
                                        <span style="${t.status === 'Completed' ? 'text-decoration:line-through;opacity:0.6;' : ''}"><strong>${esc(t.title)}</strong></span>
                                    </label>
                                    <div class="hub-desc"><span class="badge">${esc(t.priority)}</span> ${t.due_date ? String(t.due_date).slice(0, 10) : ''} ${overdue ? '<span class="badge badge-danger">Overdue</span>' : ''}</div>
                                </div>
                                <button class="btn btn-sm btn-danger modify-only" onclick="window._dotTaskDel(${t.id})"><i class="fas fa-trash"></i></button>
                            </div>`;
                        }).join('') : '<p class="hub-desc">No tasks yet.</p>'}
                    </div>
                </div>
                <div>
                    <h4 style="margin-bottom:0.65rem;">Notes &amp; Snippets (${notes.length})</h4>
                    <div class="list-stack">
                        ${notes.length ? notes.map(n => `
                            <div class="item-row">
                                <div style="max-width:75%;">
                                    <strong>${n.is_pinned ? '<i class="fas fa-thumbtack" style="color:var(--dot-gold);"></i> ' : ''}${esc(n.title)}</strong> <span class="badge">${esc(n.category)}</span>
                                    <div class="hub-desc">${esc((n.content || '').slice(0, 100))}</div>
                                    ${n.code_snippet ? `<pre style="margin-top:0.4rem; padding:0.45rem; background:var(--dot-bg-soft); border-radius:8px; font-size:0.75rem; overflow:auto;">${esc(n.code_snippet)}</pre>` : ''}
                                </div>
                                <div class="modify-only" style="display:flex; gap:0.35rem;">
                                    <button class="btn btn-sm" onclick="window._dotNotePin(${n.id}, ${!n.is_pinned})"><i class="fas fa-thumbtack"></i></button>
                                    <button class="btn btn-sm btn-danger" onclick="window._dotNoteDel(${n.id})"><i class="fas fa-trash"></i></button>
                                </div>
                            </div>`).join('') : '<p class="hub-desc">No notes yet.</p>'}
                    </div>
                </div>
            </div>`;

        window._dotTaskToggle = async (id, done) => { await apiFetch(`/api/dot/tasks/${id}`, { method: 'PATCH', body: JSON.stringify({ status: done ? 'Completed' : 'Pending' }) }); refreshSummary(); renderNotesTasks(); };
        window._dotTaskDel = async id => { await apiFetch(`/api/dot/tasks/${id}`, { method: 'DELETE' }); refreshSummary(); renderNotesTasks(); };
        window._dotNotePin = async (id, is_pinned) => { await apiFetch(`/api/dot/notes/${id}`, { method: 'PATCH', body: JSON.stringify({ is_pinned }) }); renderNotesTasks(); };
        window._dotNoteDel = async id => { await apiFetch(`/api/dot/notes/${id}`, { method: 'DELETE' }); renderNotesTasks(); };
        $('nt-add-task').onclick = openTaskModal;
        $('nt-add-note').onclick = openNoteModal;
    }

    function openTaskModal() {
        openModal('Add Task', `
            <form id="task-form" class="list-stack">
                <input class="input" name="title" placeholder="Task title *" required>
                <div class="form-grid">
                    <select class="select" name="priority"><option>Low</option><option selected>Medium</option><option>High</option></select>
                    <input type="date" class="input" name="due_date">
                </div>
                <button class="btn btn-gold" type="submit">Add Task</button>
            </form>`);
        setTimeout(() => {
            $('task-form').onsubmit = async e => {
                e.preventDefault();
                await apiFetch('/api/dot/tasks', { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData($('task-form')).entries())) });
                closeModal(); refreshSummary();
                if (state.activeModule === 'notes-tasks') renderNotesTasks();
            };
        }, 20);
    }

    function openNoteModal() {
        openModal('New Note / Code Snippet', `
            <form id="note-form" class="list-stack">
                <input class="input" name="title" placeholder="Note title *" required>
                <input class="input" name="category" placeholder="Category (e.g. DSA, Interview, General)" value="General">
                <textarea class="textarea" name="content" placeholder="Note content..."></textarea>
                <textarea class="textarea" name="code_snippet" placeholder="Optional code snippet..." style="font-family:monospace;"></textarea>
                <label style="display:flex; gap:0.5rem; align-items:center;"><input type="checkbox" name="is_pinned"> Pin important note</label>
                <button class="btn btn-gold" type="submit">Save Note</button>
            </form>`);
        setTimeout(() => {
            $('note-form').onsubmit = async e => {
                e.preventDefault();
                const fd = new FormData($('note-form'));
                const body = Object.fromEntries(fd.entries());
                body.is_pinned = fd.get('is_pinned') === 'on';
                await apiFetch('/api/dot/notes', { method: 'POST', body: JSON.stringify(body) });
                closeModal();
                if (state.activeModule === 'notes-tasks') renderNotesTasks();
            };
        }, 20);
    }

    // ==================== 8. FINANCE TRACKER (INDEPENDENT) ====================
    async function renderFinance() {
        $('workspace-title').innerHTML = '<i class="fas fa-wallet" style="color:var(--dot-gold);"></i> Personal Finance Tracker';
        $('workspace-actions').innerHTML = `
            <button class="btn btn-sm btn-gold modify-only" id="fin-add-btn"><i class="fas fa-plus"></i> Add Transaction</button>
            <button class="btn btn-sm btn-soft modify-only" id="fin-budget-btn"><i class="fas fa-sliders-h"></i> Set Budget</button>
            <button class="btn btn-sm" id="fin-export-btn"><i class="fas fa-file-csv"></i> Export CSV</button>`;
        const { monthKey, monthlyBudget, transactions } = await apiFetch('/api/dot/finance');
        const monthTx = transactions.filter(t => String(t.tx_date).startsWith(monthKey));
        const income = monthTx.filter(t => t.tx_type === 'Income').reduce((s, t) => s + Number(t.amount), 0);
        const expense = monthTx.filter(t => t.tx_type === 'Expense').reduce((s, t) => s + Number(t.amount), 0);
        const pct = monthlyBudget > 0 ? Math.min(100, Math.round((expense / monthlyBudget) * 100)) : 0;

        $('workspace-body').innerHTML = `
            <div class="stats-grid" style="grid-template-columns:repeat(3,1fr); margin-bottom:1rem;">
                <div class="card" style="background:var(--dot-card-tint);"><div class="hub-desc">Monthly Income</div><div class="stat-num" style="color:var(--dot-success);">₹${income.toFixed(0)}</div></div>
                <div class="card" style="background:var(--dot-card-tint);"><div class="hub-desc">Monthly Expense</div><div class="stat-num" style="color:var(--dot-danger);">₹${expense.toFixed(0)}</div></div>
                <div class="card" style="background:var(--dot-card-tint);"><div class="hub-desc">Budget (${monthKey})</div><div class="stat-num">₹${monthlyBudget.toFixed(0)}</div><div class="bar-track" style="margin-top:0.4rem;"><div class="bar-fill" style="width:${pct}%;"></div></div></div>
            </div>
            <div class="list-stack">
                ${transactions.length ? transactions.map(t => `
                    <div class="item-row">
                        <div><strong>${esc(t.category)}</strong> <span class="badge ${t.tx_type === 'Income' ? 'badge-success' : 'badge-danger'}">${esc(t.tx_type)}</span><div class="hub-desc">${String(t.tx_date).slice(0, 10)} ${t.description ? '• ' + esc(t.description) : ''}</div></div>
                        <div style="display:flex; gap:0.65rem; align-items:center;"><strong>₹${Number(t.amount).toFixed(2)}</strong><button class="btn btn-sm btn-danger modify-only" onclick="window._dotTxDel(${t.id})"><i class="fas fa-trash"></i></button></div>
                    </div>`).join('') : '<p class="hub-desc">No transactions recorded yet.</p>'}
            </div>`;

        window._dotTxDel = async id => { await apiFetch(`/api/dot/finance/transactions/${id}`, { method: 'DELETE' }); renderFinance(); };
        $('fin-budget-btn').onclick = async () => {
            const val = prompt(`Monthly budget for ${monthKey} (₹):`, monthlyBudget);
            if (val !== null) { await apiFetch('/api/dot/finance/budget', { method: 'PUT', body: JSON.stringify({ month_key: monthKey, monthly_limit: Number(val) }) }); renderFinance(); }
        };
        $('fin-export-btn').onclick = () => {
            const csv = ['Date,Type,Category,Amount,Description', ...transactions.map(t => `${String(t.tx_date).slice(0, 10)},${t.tx_type},${t.category},${t.amount},"${(t.description || '').replace(/"/g, '""')}"`)].join('\n');
            const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' })); a.download = `dot-finance-${monthKey}.csv`; a.click();
        };
        $('fin-add-btn').onclick = () => openModal('Add Transaction', `
            <form id="tx-form" class="list-stack">
                <div class="form-grid">
                    <select class="select" name="tx_type"><option>Expense</option><option>Income</option></select>
                    <input class="input" name="category" placeholder="Category (Food, Travel, Salary)" required>
                </div>
                <div class="form-grid">
                    <input type="number" step="0.01" class="input" name="amount" placeholder="Amount (₹) *" required>
                    <input type="date" class="input" name="tx_date" value="${new Date().toISOString().slice(0, 10)}">
                </div>
                <input class="input" name="description" placeholder="Description">
                <button class="btn btn-gold" type="submit">Save Transaction</button>
            </form>`);
        setTimeout(() => {
            $('tx-form').onsubmit = async e => {
                e.preventDefault();
                await apiFetch('/api/dot/finance/transactions', { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData($('tx-form')).entries())) });
                closeModal(); renderFinance();
            };
        }, 20);
    }

    // ==================== 8.5 MY TIMETABLE ====================
    async function renderTimetable() {
        $('workspace-title').innerHTML = '<i class="fas fa-calendar-week" style="color:var(--dot-gold);"></i> MY TIMETABLE';
        $('workspace-actions').innerHTML = `
            <button class="btn btn-sm btn-gold modify-only" id="tt-add-btn"><i class="fas fa-plus"></i> Add Class</button>
            <button class="btn btn-sm btn-soft modify-only" id="tt-timings-btn"><i class="fas fa-clock"></i> Period Timings</button>
            <button class="btn btn-sm" id="tt-print-btn"><i class="fas fa-print"></i> Print / PDF</button>`;

        const { entries, timings } = await apiFetch('/api/dot/timetable');
        const days = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
        const shortDay = { Monday: 'Mon', Tuesday: 'Tue', Wednesday: 'Wed', Thursday: 'Thu', Friday: 'Fri', Saturday: 'Sat' };
        const jsDayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
        const todayName = jsDayNames[new Date().getDay()];
        const defaultMobileDay = days.includes(todayName) ? todayName : 'Monday';

        const timingMap = {};
        timings.forEach(t => { timingMap[t.period_number] = t; });

        const nowHHMM = new Date().toTimeString().slice(0, 5);
        function isCurrentPeriod(day, period) {
            if (day !== todayName) return false;
            const tm = timingMap[period];
            if (!tm || !tm.start_time || !tm.end_time) return false;
            return nowHHMM >= tm.start_time && nowHHMM <= tm.end_time;
        }

        // Consistent colour class per subject prefix
        const colorCache = {};
        let colorIdx = 0;
        function getColorClass(code) {
            const key = String(code || '').split('-')[0];
            if (!colorCache[key]) {
                colorCache[key] = `tt-c${colorIdx % 6}`;
                colorIdx += 1;
            }
            return colorCache[key];
        }

        const entryMap = {};
        entries.forEach(e => {
            getColorClass(e.subject_code);
            entryMap[`${e.day_of_week}-${e.period_number}`] = e;
        });

        let selectedMobileDay = state.ttMobileDay || defaultMobileDay;
        let selectedMobilePeriod = state.ttMobilePeriod || null;

        $('workspace-body').innerHTML = `
            <div class="item-row" style="margin-bottom:0.85rem; flex-wrap:wrap; gap:0.45rem;">
                <span class="badge">07:10–08:50 AM</span>
                <span class="hub-desc">30m Break</span>
                <span class="badge">09:20–11:00 AM</span>
                <span class="hub-desc">10m Break</span>
                <span class="badge">11:10–12:50 PM</span>
                <span class="hub-desc">Lunch Break</span>
                <span class="badge">01:50–03:30 PM</span>
                <span class="hub-desc">10m Break</span>
                <span class="badge">03:40–05:30 PM</span>
            </div>
            <div class="tt-toolbar">
                <input id="tt-search" class="input" style="max-width:230px;" placeholder="Search subject code or room...">
                <select id="tt-day-filter" class="select" style="max-width:170px;">
                    <option value="All">All Days (Mon–Sat)</option>
                    ${days.map(d => `<option value="${d}">${d}${d === todayName ? ' (Today)' : ''}</option>`).join('')}
                </select>
                <span class="hub-desc">${state.modifyMode ? 'Click any period cell to add, edit, change room, or delete.' : 'View-only mode. Click Modify in the header to edit.'}</span>
            </div>
            <div class="tt-desktop-view">
                <div class="tt-scroll-wrap">
                    <table class="tt-table" id="tt-grid-table"></table>
                </div>
            </div>
            <div class="tt-mobile-view">
                <div class="tt-day-tabs" id="tt-mobile-days"></div>
                <div class="tt-period-strip" id="tt-mobile-periods"></div>
                <div class="list-stack" id="tt-mobile-cards"></div>
            </div>`;

        function drawDesktop() {
            const q = $('tt-search').value.trim().toLowerCase();
            const dayFilter = $('tt-day-filter').value;
            const visibleDays = dayFilter === 'All' ? days : [dayFilter];

            const thead = `<thead><tr><th class="tt-sticky-col">Day</th>${Array.from({ length: 24 }, (_, i) => {
                const p = i + 1;
                const tm = timingMap[p];
                return `<th>P${p}${tm && tm.start_time ? `<div style="font-size:0.65rem;font-weight:500;opacity:0.8;">${esc(tm.start_time)}${tm.end_time ? '-' + esc(tm.end_time) : ''}</div>` : ''}</th>`;
            }).join('')}</tr></thead>`;

            const tbody = `<tbody>${visibleDays.map(day => {
                const rowClass = day === todayName ? 'tt-row-today' : '';
                const cells = Array.from({ length: 24 }, (_, i) => {
                    const p = i + 1;
                    const item = entryMap[`${day}-${p}`];
                    const nowClass = isCurrentPeriod(day, p) ? ' tt-now' : '';
                    if (!item) {
                        if (q) return `<td class="tt-cell tt-free" style="opacity:0.35;">-</td>`;
                        return `<td class="tt-cell tt-free${nowClass}" onclick="window._dotTtCell('${day}', ${p}, null)" title="Free period — click to add">-</td>`;
                    }
                    const matches = !q || `${item.subject_code} ${item.course_name} ${item.section} ${item.room_no}`.toLowerCase().includes(q);
                    const cls = getColorClass(item.subject_code);
                    return `<td class="tt-cell ${cls}${nowClass}" style="${matches ? '' : 'opacity:0.22;'}" onclick="window._dotTtCell('${day}', ${p}, ${item.id})">
                        <div class="tt-code">${esc(item.subject_code)}${item.is_flagged ? ' 🚩' : ''}</div>
                        <div class="tt-meta">${item.section ? esc(item.section) + ' • ' : ''}${item.room_no ? 'Room ' + esc(item.room_no) : ''}</div>
                        ${item.course_name ? `<div class="tt-meta" style="font-weight:500;">${esc(item.course_name)}</div>` : ''}
                    </td>`;
                }).join('');
                return `<tr class="${rowClass}"><td class="tt-sticky-col">${shortDay[day]}${day === todayName ? '<div style="font-size:0.62rem;">TODAY</div>' : ''}</td>${cells}</tr>`;
            }).join('')}</tbody>`;

            $('tt-grid-table').innerHTML = thead + tbody;
        }

        function drawMobile() {
            const q = $('tt-search').value.trim().toLowerCase();
            $('tt-mobile-days').innerHTML = days.map(d => `
                <button type="button" class="tt-tab-btn ${d === selectedMobileDay ? 'active' : ''}" onclick="window._dotTtMobDay('${d}')">
                    ${shortDay[d]}${d === todayName ? ' • Today' : ''}
                </button>`).join('');

            $('tt-mobile-periods').innerHTML = `<button type="button" class="tt-tab-btn ${!selectedMobilePeriod ? 'active' : ''}" onclick="window._dotTtMobPeriod(null)">All</button>` +
                Array.from({ length: 24 }, (_, i) => {
                    const p = i + 1;
                    const hasClass = Boolean(entryMap[`${selectedMobileDay}-${p}`]);
                    return `<button type="button" class="tt-tab-btn ${selectedMobilePeriod === p ? 'active' : ''}" onclick="window._dotTtMobPeriod(${p})">P${p}${hasClass ? ' •' : ''}</button>`;
                }).join('');

            const periodsToShow = selectedMobilePeriod ? [selectedMobilePeriod] : Array.from({ length: 24 }, (_, i) => i + 1);
            const cards = periodsToShow.map(p => {
                const item = entryMap[`${selectedMobileDay}-${p}`];
                const tm = timingMap[p];
                const timeStr = tm && tm.start_time ? `${tm.start_time}${tm.end_time ? ' – ' + tm.end_time : ''}` : 'No timing set';
                if (!item) {
                    if (q) return '';
                    return `<div class="item-row" style="border-style:dashed;">
                        <div><strong>Period ${p}</strong> <span class="badge">Free</span><div class="hub-desc">${esc(timeStr)}</div></div>
                        <button class="btn btn-sm btn-soft modify-only" onclick="window._dotTtCell('${selectedMobileDay}', ${p}, null)"><i class="fas fa-plus"></i> Add</button>
                    </div>`;
                }
                if (q && !`${item.subject_code} ${item.course_name} ${item.section} ${item.room_no}`.toLowerCase().includes(q)) return '';
                const nowBadge = isCurrentPeriod(selectedMobileDay, p) ? '<span class="badge badge-success">Now</span>' : '';
                return `<div class="item-row ${getColorClass(item.subject_code)}">
                    <div>
                        <strong>P${p}: ${esc(item.subject_code)}</strong> ${nowBadge}
                        <div class="hub-desc">${item.section ? 'Section ' + esc(item.section) + ' • ' : ''}${item.room_no ? 'Room ' + esc(item.room_no) : ''} &bull; ${esc(timeStr)}</div>
                        ${item.course_name ? `<div class="hub-desc">${esc(item.course_name)}</div>` : ''}
                    </div>
                    <div class="modify-only" style="display:flex; gap:0.35rem;">
                        <button class="btn btn-sm" onclick="window._dotTtCell('${selectedMobileDay}', ${p}, ${item.id})"><i class="fas fa-edit"></i></button>
                        <button class="btn btn-sm btn-danger" onclick="window._dotTtDel(${item.id})"><i class="fas fa-trash"></i></button>
                    </div>
                </div>`;
            }).filter(Boolean);

            $('tt-mobile-cards').innerHTML = cards.length ? cards.join('') : '<p class="hub-desc">No matching periods for this day.</p>';
        }

        window._dotTtMobDay = d => { selectedMobileDay = d; state.ttMobileDay = d; drawMobile(); };
        window._dotTtMobPeriod = p => { selectedMobilePeriod = p; state.ttMobilePeriod = p; drawMobile(); };
        $('tt-search').oninput = () => { drawDesktop(); drawMobile(); };
        $('tt-day-filter').onchange = drawDesktop;

        window._dotTtDel = async id => {
            if (!confirm('Delete this timetable entry?')) return;
            await apiFetch(`/api/dot/timetable/${id}`, { method: 'DELETE' });
            closeModal();
            renderTimetable();
        };

        window._dotTtCell = (day, period, entryId) => {
            const existing = entryId ? entries.find(e => e.id === entryId) : null;
            if (!state.modifyMode) {
                if (!existing) return;
                const tm = timingMap[period];
                const timeStr = tm && tm.start_time ? `${tm.start_time}${tm.end_time ? ' – ' + tm.end_time : ''}` : 'Not set';
                openModal(`${esc(day)} — Period ${period}`, `
                    <div class="list-stack">
                        <div class="item-row"><div><strong>Subject Code</strong><div class="hub-desc">${esc(existing.subject_code)}</div></div></div>
                        ${existing.course_name ? `<div class="item-row"><div><strong>Subject Name</strong><div class="hub-desc">${esc(existing.course_name)}</div></div></div>` : ''}
                        <div class="item-row"><div><strong>Section &amp; Room</strong><div class="hub-desc">${esc(existing.section || '-')} &bull; Room ${esc(existing.room_no || '-')}</div></div></div>
                        <div class="item-row"><div><strong>Timing</strong><div class="hub-desc">${esc(timeStr)}</div></div></div>
                    </div>`);
                return;
            }
            openModal(existing ? `Edit ${esc(day)} P${period}` : `Add Class — ${esc(day)} P${period}`, `
                <form id="tt-entry-form" class="list-stack">
                    <div class="form-grid">
                        <select class="select" name="day_of_week">${days.map(d => `<option ${d === day ? 'selected' : ''}>${d}</option>`).join('')}</select>
                        <input type="number" min="1" max="24" class="input" name="period_number" value="${period}" required>
                    </div>
                    <input class="input" name="subject_code" value="${esc(existing?.subject_code || '')}" placeholder="Subject Code (e.g. OEBT0005-L) *" required>
                    <input class="input" name="course_name" value="${esc(existing?.course_name || '')}" placeholder="Course Name (optional)">
                    <div class="form-grid">
                        <input class="input" name="section" value="${esc(existing?.section || '')}" placeholder="Section (e.g. S-6)">
                        <input class="input" name="room_no" value="${esc(existing?.room_no || '')}" placeholder="Room No (e.g. L311)">
                    </div>
                    <label style="display:flex; gap:0.5rem; align-items:center;">
                        <input type="checkbox" name="is_flagged" ${existing?.is_flagged ? 'checked' : ''}> Flag for manual check
                    </label>
                    <div style="display:flex; gap:0.5rem; flex-wrap:wrap;">
                        <button type="submit" class="btn btn-gold" style="flex:1;">${existing ? 'Save Changes' : 'Add Entry'}</button>
                        ${existing ? `<button type="button" class="btn btn-danger" onclick="window._dotTtDel(${existing.id})"><i class="fas fa-trash"></i> Delete</button>` : ''}
                    </div>
                </form>`);
            setTimeout(() => {
                $('tt-entry-form').onsubmit = async e => {
                    e.preventDefault();
                    const fd = new FormData($('tt-entry-form'));
                    const body = Object.fromEntries(fd.entries());
                    body.is_flagged = fd.get('is_flagged') === 'on';
                    if (existing) {
                        await apiFetch(`/api/dot/timetable/${existing.id}`, { method: 'PATCH', body: JSON.stringify(body) });
                    } else {
                        await apiFetch('/api/dot/timetable', { method: 'POST', body: JSON.stringify(body) });
                    }
                    closeModal();
                    renderTimetable();
                };
            }, 20);
        };

        $('tt-add-btn').onclick = () => window._dotTtCell(selectedMobileDay, 1, null);
        $('tt-print-btn').onclick = () => window.print();
        $('tt-timings-btn').onclick = () => {
            openModal('Configure Period Timings (Optional)', `
                <form id="tt-timings-form" class="list-stack">
                    <p class="hub-desc">Enter start and end times (e.g. 09:00 and 09:50) for any periods you want highlighted.</p>
                    <div style="max-height:50vh; overflow-y:auto; display:flex; flex-direction:column; gap:0.5rem;">
                        ${Array.from({ length: 24 }, (_, i) => {
                            const p = i + 1;
                            const tm = timingMap[p] || {};
                            return `<div style="display:grid; grid-template-columns:60px 1fr 1fr; gap:0.5rem; align-items:center;">
                                <strong>P${p}</strong>
                                <input type="time" class="input" name="start_${p}" value="${esc(tm.start_time || '')}">
                                <input type="time" class="input" name="end_${p}" value="${esc(tm.end_time || '')}">
                            </div>`;
                        }).join('')}
                    </div>
                    <button type="submit" class="btn btn-gold">Save Timings</button>
                </form>`);
            setTimeout(() => {
                $('tt-timings-form').onsubmit = async e => {
                    e.preventDefault();
                    const fd = new FormData($('tt-timings-form'));
                    const payload = Array.from({ length: 24 }, (_, i) => {
                        const p = i + 1;
                        return { period_number: p, start_time: fd.get(`start_${p}`) || '', end_time: fd.get(`end_${p}`) || '' };
                    });
                    await apiFetch('/api/dot/timetable/timings', { method: 'PUT', body: JSON.stringify({ timings: payload }) });
                    closeModal();
                    renderTimetable();
                };
            }, 20);
        };

        drawDesktop();
        drawMobile();
    }

    // ==================== 9. SECURITY CENTER ====================
    async function renderSecurity() {
        $('workspace-title').innerHTML = '<i class="fas fa-shield-alt" style="color:var(--dot-gold);"></i> Security Center';
        $('workspace-actions').innerHTML = `<button class="btn btn-sm btn-danger modify-only" id="sec-logout-all"><i class="fas fa-power-off"></i> Logout All Devices</button>`;
        const { totpEnabled, sessions, logs } = await apiFetch('/api/dot/security');
        $('workspace-body').innerHTML = `
            <div class="item-row" style="margin-bottom:1rem;">
                <div><strong>Google OAuth + Authenticator TOTP</strong><div class="hub-desc">Allowlisted account: ${esc(state.user?.email)}</div></div>
                <span class="badge badge-success">${totpEnabled ? '2FA Active' : 'Pending'}</span>
            </div>
            <h4 style="margin-bottom:0.5rem;">Active Sessions (${sessions.length})</h4>
            <div class="list-stack" style="margin-bottom:1rem;">
                ${sessions.map(s => `<div class="item-row"><div><strong>${s.is_current ? 'Current Session' : 'Other Session'}</strong> <span class="hub-desc">IP: ${esc(s.ip_address)} &bull; Expires: ${new Date(s.expires_at).toLocaleString()}</span></div>${!s.is_current ? `<button class="btn btn-sm btn-danger modify-only" onclick="window._dotRevokeSess(${s.id})">Revoke</button>` : '<span class="badge badge-success">Active</span>'}</div>`).join('')}
            </div>
            <h4 style="margin-bottom:0.5rem;">Security Activity Logs</h4>
            <div class="list-stack">
                ${logs.map(l => `<div class="item-row"><div><strong>${esc(l.event_type)}</strong> &mdash; ${esc(l.details || l.email)}<div class="hub-desc">IP: ${esc(l.ip_address)} &bull; ${new Date(l.created_at).toLocaleString()}</div></div></div>`).join('') || '<p class="hub-desc">No logs yet.</p>'}
            </div>`;
        window._dotRevokeSess = async id => { await apiFetch(`/api/dot/security/sessions/${id}`, { method: 'DELETE' }); renderSecurity(); };
        $('sec-logout-all').onclick = async () => {
            await apiFetch('/api/dot/security/logout-all', { method: 'POST' });
            sessionStorage.removeItem(SESSION_TOKEN_KEY);
            showLocked('Signed out from all devices.', 'info');
        };
    }

    // ==================== 10. QUICK LINKS & SETTINGS ====================
    async function renderLinks() {
        $('workspace-title').innerHTML = '<i class="fas fa-link" style="color:var(--dot-gold);"></i> Quick Links Manager';
        $('workspace-actions').innerHTML = `<button class="btn btn-sm btn-gold modify-only" id="lnk-add-btn"><i class="fas fa-plus"></i> Save Link</button>`;
        const { links } = await apiFetch('/api/dot/links');
        $('workspace-body').innerHTML = `
            <div class="list-stack">
                ${links.map(l => `<div class="item-row"><div><i class="${esc(l.icon_class || 'fas fa-link')}" style="color:var(--dot-gold);"></i> <strong>${esc(l.title)}</strong> <span class="hub-desc">${esc(l.url)}</span></div><div style="display:flex; gap:0.4rem;"><a href="${esc(l.url)}" target="_blank" rel="noopener noreferrer" class="btn btn-sm">Open</a><button class="btn btn-sm btn-danger modify-only" onclick="window._dotLnkDel(${l.id})"><i class="fas fa-trash"></i></button></div></div>`).join('')}
            </div>`;
        window._dotLnkDel = async id => { await apiFetch(`/api/dot/links/${id}`, { method: 'DELETE' }); loadQuickLinksBar(); renderLinks(); };
        $('lnk-add-btn').onclick = openLinkModal;
    }

    function openLinkModal() {
        openModal('Save Quick Link', `
            <form id="lnk-form" class="list-stack">
                <input class="input" name="title" placeholder="Title (e.g. LeetCode) *" required>
                <input class="input" name="url" placeholder="https://..." required>
                <input class="input" name="icon_class" placeholder="FontAwesome icon (e.g. fas fa-code)" value="fas fa-link">
                <button class="btn btn-gold" type="submit">Save Link</button>
            </form>`);
        setTimeout(() => {
            $('lnk-form').onsubmit = async e => {
                e.preventDefault();
                await apiFetch('/api/dot/links', { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData($('lnk-form')).entries())) });
                closeModal(); loadQuickLinksBar();
                if (state.activeModule === 'links') renderLinks();
            };
        }, 20);
    }

    function openSettingsModal() {
        const s = state.settings || {};
        openModal('Dashboard &amp; Profile Settings', `
            <form id="set-form" class="list-stack">
                <input class="input" name="quote" value="${esc(s.quote || '')}" placeholder="Motivational Quote">
                <input class="input" name="cgpa" value="${esc(s.cgpa || '')}" placeholder="Overall CGPA">
                <input class="input" name="github_url" value="${esc(s.github_url || '')}" placeholder="GitHub URL">
                <input class="input" name="linkedin_url" value="${esc(s.linkedin_url || '')}" placeholder="LinkedIn URL">
                <input class="input" name="leetcode_url" value="${esc(s.leetcode_url || '')}" placeholder="LeetCode URL">
                <input class="input" name="hackerrank_url" value="${esc(s.hackerrank_url || '')}" placeholder="HackerRank URL">
                <input class="input" name="portfolio_url" value="${esc(s.portfolio_url || '')}" placeholder="Portfolio Website URL">
                <input class="input" name="resume_url" value="${esc(s.resume_url || '')}" placeholder="Resume URL">
                <input class="input" name="skills_summary" value="${esc(s.skills_summary || '')}" placeholder="Technical Skills">
                <input class="input" name="internship_summary" value="${esc(s.internship_summary || '')}" placeholder="Internship Experience">
                <button class="btn btn-gold" type="submit">Save Settings</button>
            </form>`);
        setTimeout(() => {
            $('set-form').onsubmit = async e => {
                e.preventDefault();
                await apiFetch('/api/dot/settings', { method: 'PUT', body: JSON.stringify(Object.fromEntries(new FormData($('set-form')).entries())) });
                closeModal(); await refreshSummary();
                if (state.activeModule === 'portfolio') renderPortfolio();
            };
        }, 20);
    }
    window._dotOpenSettings = openSettingsModal;
    $('dot-settings-btn')?.addEventListener('click', openSettingsModal);

    // Quick Action Buttons
    $('qa-upload-doc')?.addEventListener('click', () => openUploadModal());
    $('qa-add-task')?.addEventListener('click', openTaskModal);
    $('qa-new-note')?.addEventListener('click', openNoteModal);
    $('qa-save-link')?.addEventListener('click', openLinkModal);
    $('qa-view-stats')?.addEventListener('click', () => { openModule('dsa'); $('dot-workspace').scrollIntoView({ behavior: 'smooth' }); });

    $('add-event-btn')?.addEventListener('click', () => {
        openModal('Add Upcoming Event', `
            <form id="evt-form" class="list-stack">
                <input class="input" name="title" placeholder="Event Title *" required>
                <div class="form-grid">
                    <select class="select" name="event_type"><option>Interview</option><option>Placement Drive</option><option>Exam</option><option>Assignment</option><option>Personal</option></select>
                    <input type="date" class="input" name="event_date" required>
                </div>
                <input class="input" name="details" placeholder="Details">
                <button class="btn btn-gold" type="submit">Add Event</button>
            </form>`);
        setTimeout(() => {
            $('evt-form').onsubmit = async e => {
                e.preventDefault();
                await apiFetch('/api/dot/events', { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData($('evt-form')).entries())) });
                closeModal(); refreshSummary();
            };
        }, 20);
    });

    // ==================== BOOT ====================
    (async function checkSession() {
        try {
            const data = await apiFetch('/api/dot/session');
            if (data?.authenticated && data.user) {
                await unlockDashboard(data.user);
                initGoogleClient(false);
                return;
            }
        } catch {
            sessionStorage.removeItem(SESSION_TOKEN_KEY);
        }
        if (/^(192\.168\.|10\.)/.test(location.hostname)) {
            const url = `${location.protocol}//localhost${location.port ? ':' + location.port : ''}${location.pathname}`;
            showAuthSection('dot-lock-view');
            setPill($('dot-auth-status'), `Use localhost instead of IP (${location.hostname}).`, 'error');
            $('dot-auth-status').innerHTML += ` <a href="${url}" style="text-decoration:underline;margin-left:4px;">Open localhost</a>`;
            return;
        }
        showLocked('Google Sign-In required to unlock your dashboard.', 'info');
        initGoogleClient(true);
    })();
})();
