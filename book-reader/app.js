/* 书籍收纳本 · iPad 只读伴读（纯静态网页，无第三方依赖） */
(function () {
  'use strict';

  const cfg = Object.assign({
    owner: 'JiangVeronica',
    repo: 'JiangVeronica.github.io',
    branch: 'main',
    basePath: '/book-reader/',
    pagesUrl: '',
  }, window.APP_CONFIG || {});

  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));
  const app = document.getElementById('app');
  const toastEl = document.getElementById('toast');

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));

  const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
  const round4 = (n) => Math.round(clamp(Number(n) || 0, 0, 1) * 10000) / 10000;

  function pad2(n) { return String(n).padStart(2, '0'); }
  function fmtLocal(d) {
    d = d || new Date();
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
  }
  function fmtHM(d) { return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`; }
  function tryParseTime(s) {
    if (!s) return 0;
    const ms = Date.parse(String(s).replace(' ', 'T'));
    return isNaN(ms) ? 0 : ms;
  }
  function entryTs(e) {
    if (!e) return 0;
    const ts = Number(e.ts);
    if (ts > 0) return ts;
    return tryParseTime(e.updated);
  }
  function pickNewer(a, b) {
    if (!a) return b ? Object.assign({}, b) : null;
    if (!b) return Object.assign({}, a);
    const at = entryTs(a), bt = entryTs(b);
    const base = bt > at ? b : (at > bt ? a : a);
    const copy = Object.assign({}, base);
    // 读完状态一旦标记就不再被旧进度覆盖（与电脑端合并规则一致）
    copy.finished = !!(a.finished || b.finished);
    return copy;
  }
  function mergeProgressMaps(local, remote) {
    const out = Object.assign({}, local || {});
    Object.keys(remote || {}).forEach((k) => { out[k] = pickNewer(out[k], remote[k]); });
    return out;
  }

  // 本机离线保存：阅读进度 + 待同步队列（localStorage，断网/重开网页都不丢）
  const LS_PROGRESS = 'bm_progress_local_v1';
  const LS_PENDING = 'bm_progress_pending_v1';
  function readLocalJSON(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return fallback;
      const v = JSON.parse(raw);
      return v == null ? fallback : v;
    } catch (e) { return fallback; }
  }
  function writeLocalJSON(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) {}
  }
  const localProgressInit = (function () {
    const m = readLocalJSON(LS_PROGRESS, {});
    return (m && typeof m === 'object' && !Array.isArray(m)) ? m : {};
  })();
  const pendingInit = (function () {
    const a = readLocalJSON(LS_PENDING, []);
    return new Set(Array.isArray(a) ? a.filter((k) => typeof k === 'string') : []);
  })();

  let toastTimer = null;
  function toast(msg, ms) {
    if (!toastEl) return;
    toastEl.textContent = msg;
    toastEl.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toastEl.hidden = true; }, ms || 2200);
  }

  function utf8ToB64(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(bin);
  }
  function b64ToUtf8(b64) {
    const bin = atob(String(b64 || '').replace(/\s+/g, ''));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  }

  const state = {
    active: [],
    booklists: [],
    excerpts: [],
    progress: localProgressInit,
    pending: pendingInit,
    token: localStorage.getItem('bm_ipad_token') || '',
    loaded: false,
    lastLoaded: 0,
    fontSize: clamp(Number(localStorage.getItem('bm_font_size') || 19), 16, 30),
    autoSec: Number(localStorage.getItem('bm_auto_sec') || 30) || 30,
    reader: null,
    pushTimer: null,
    pushAgain: false,
    pushingAll: false,
    syncBackoff: 0,
  };

  function persistLocalProgress() {
    writeLocalJSON(LS_PROGRESS, state.progress || {});
  }
  function persistPending() {
    writeLocalJSON(LS_PENDING, Array.from(state.pending));
  }
  function markPending(key) {
    state.pending.add(key);
    persistPending();
  }

  function applyFontSize() {
    document.documentElement.style.setProperty('--reader-font-size', state.fontSize + 'px');
  }

  function dataUrl(name) {
    return `data/${name}?t=${Date.now()}`;
  }

  async function fetchJSON(name) {
    const res = await fetch(dataUrl(name), { cache: 'no-store' });
    if (!res.ok) throw new Error(`${name}（HTTP ${res.status}）`);
    return res.json();
  }

  async function loadAll() {
    try {
      const [active, booklists, excerpts, progress] = await Promise.all([
        fetchJSON('active_books.json'),
        fetchJSON('booklists.json'),
        fetchJSON('excerpts.json'),
        fetchJSON('progress.json'),
      ]);
      state.active = Array.isArray(active.books) ? active.books : [];
      state.booklists = Array.isArray(booklists.lists) ? booklists.lists : [];
      state.excerpts = Array.isArray(excerpts.excerpts) ? excerpts.excerpts : [];
      state.progress = mergeProgressMaps(state.progress, (progress && progress.books) || {});
      state.loaded = true;
      state.lastLoaded = Date.now();
      persistLocalProgress();
      // 联网时把壳和公共数据存一份到本机缓存（供飞机上离线打开）
      try { primeOfflineBase(); } catch (e) {}
      // 有断网期间留下的进度：自动补传
      if (state.pending.size && state.token) schedulePush(300);
      return true;
    } catch (err) {
      state.loaded = true;
      toast('加载失败：' + (err && err.message ? err.message : '请稍后重试'), 3200);
      return false;
    }
  }

  async function loadProgressFresh() {
    try {
      const p = await fetchJSON('progress.json');
      if (p && p.books) { state.progress = mergeProgressMaps(state.progress, p.books); persistLocalProgress(); }
    } catch (err) { /* 进度读取失败不挡阅读 */ }
  }

  // ---------------------------------------------------------------- 顶部/页面外壳
  function topbar(activeTab) {
    const tabs = [
      ['#/', '在读', 'home'],
      ['#/booklists', '书单', 'booklists'],
      ['#/excerpts', '摘抄', 'excerpts'],
      ['#/settings', '设置', 'settings'],
    ];
    return `<header class="topbar">
      <a class="brand-wrap" href="#/">
        <span class="brand">书籍收纳本</span>
        <span class="brand-sub">掌上阅读 · 只读</span>
      </a>
      <nav class="tabs">
        ${tabs.map(([href, label, key]) => `<a class="tab ${activeTab === key ? 'active' : ''}" href="${href}">${label}</a>`).join('')}
      </nav>
    </header>`;
  }

  function spineColor(title) {
    const palette = ['#786451', '#6a735a', '#66707b', '#8a6153', '#726079', '#5f7570', '#7c6d4e', '#6d5d58'];
    let h = 0;
    const s = String(title || '');
    for (let i = 0; i < s.length; i++) h = ((h * 31) + s.charCodeAt(i)) >>> 0;
    return palette[h % palette.length];
  }

  // ---------------------------------------------------------------- 在读首页
  function progressInfo(book) {
    const e = state.progress[book.key];
    const total = Math.max(1, Number(book.chapter_count) || 1);
    if (!e) return { has: false, total, spine: 0, pct: 0, text: '还没开始', updated: '' };
    const spine = clamp(Number(e.spine) || 0, 0, total - 1);
    const y = clamp(Number(e.yview) || 0, 0, 1);
    const pct = clamp(Math.round(((spine + y) / total) * 100), 0, 100);
    return {
      has: true, total, spine, pct,
      text: `第 ${spine + 1} / ${total} 章`,
      updated: e.updated || '',
    };
  }

  function renderHome() {
    const active = state.active.slice().sort((a, b) => {
      const ta = entryTs(state.progress[a.key]) || 0;
      const tb = entryTs(state.progress[b.key]) || 0;
      if (tb !== ta) return tb - ta;
      return String(a.title || '').localeCompare(String(b.title || ''), 'zh-Hans-CN');
    });
    let cards = '';
    if (!active.length) {
      cards = `<div class="empty-box">
        <div class="empty-icon">书</div>
        <strong>现在没有在读的电子书</strong>
        <span>在电脑上打开一本书读几页，它会自动同步到这里；读完后自动从云端移除。</span>
      </div>`;
    } else {
      cards = `<div class="active-grid">${active.map((b) => {
        const p = progressInfo(b);
        const author = b.author ? b.author : '未知作者';
        return `<a class="active-card" href="#/reader/${encodeURIComponent(b.id)}" style="--spine:${spineColor(b.title)}">
          <span class="book-spine"></span>
          <div class="card-body">
            <div class="fmt">${esc(b.format || '电子书')}${b.category ? ' · ' + esc(b.category) : ''}</div>
            <h3>${esc(b.title || '未命名')}</h3>
            <p class="author">${esc(author)}</p>
            <div class="progress-line">
              <div class="progress-meta"><span>${esc(p.text)}</span><span>${p.pct}%</span></div>
              <div class="progress-track"><div class="progress-fill" style="width:${p.pct}%"></div></div>
              <div class="continue-hint">${p.has ? '继续读 →' : '开始读 →'}</div>
            </div>
          </div>
        </a>`;
      }).join('')}</div>`;
    }
    const stamp = state.lastLoaded ? `数据读取于 ${fmtHM(new Date(state.lastLoaded))}` : '只读同步';
    app.innerHTML = `${topbar('home')}
      <main class="wrap">
        <div class="hero">
          <div>
            <h1>正在读</h1>
            <p>电脑上读到一半的书会出现在这里，点开接着上次的位置读。</p>
          </div>
          <button class="btn-ghost" data-action="refresh-data">刷新</button>
        </div>
        <div class="section-head"><h2>在读电子书</h2><span class="meta">${active.length} 本 · ${stamp}</span></div>
        ${cards}
      </main>`;
  }

  // ---------------------------------------------------------------- 书单
  function listCard(b, dupCount) {
    const searchBlob = [
      b.title, b.author, b.original_title, b.category, b.intro, b.summary,
      ...(b.chapters || []).map((c) => (c.title || '') + ' ' + (c.summary || '')),
    ].join(' ').toLowerCase();
    const badges = [];
    if (dupCount > 1) badges.push(`<span class="badge dup">重复（${dupCount}）</span>`);
    if (b.rating) badges.push(`<span class="badge rating">评分 ${esc(b.rating)}</span>`);
    if (b.category) badges.push(`<span class="badge">${esc(b.category)}</span>`);
    const chapters = b.chapters || [];
    const chapHtml = chapters.length
      ? `<details class="chapters"><summary>分章梳理（${chapters.length} 章）</summary>${
          chapters.map((c, i) => `<div class="chap-item"><div class="chap-t">${esc(c.title || ('第 ' + (i + 1) + ' 部分'))}</div><p>${esc(c.summary || '')}</p></div>`).join('')
        }</details>`
      : `<div class="empty-inline">这本书还没有分章梳理</div>`;
    return `<article class="list-card" data-search="${esc(searchBlob)}">
      ${badges.length ? `<div class="badges">${badges.join('')}</div>` : ''}
      <h3>${esc(b.title || '未命名')}</h3>
      ${b.original_title ? `<p class="original">${esc(b.original_title)}</p>` : ''}
      <p class="byline">${esc(b.author || '未知作者')}</p>
      ${b.intro ? `<p class="intro">${esc(b.intro)}</p>` : ''}
      ${b.summary ? `<div class="summary"><div class="label">全书概览</div><p>${esc(b.summary)}</p></div>` : ''}
      ${chapHtml}
    </article>`;
  }

  function renderBooklists() {
    const counts = {};
    state.booklists.forEach((l) => (l.books || []).forEach((b) => {
      counts[b.book_id] = (counts[b.book_id] || 0) + 1;
    }));
    const totalBooks = state.booklists.reduce((n, l) => n + ((l.books || []).length), 0);
    const sections = state.booklists.map((l) => {
      const books = l.books || [];
      return `<section class="list-section">
        <div class="list-head"><h2>${esc(l.name || '未命名书单')}</h2><span class="count">${books.length} 本</span></div>
        ${l.note ? `<p class="list-note">${esc(l.note)}</p>` : ''}
        ${books.length ? `<div class="list-grid">${books.map((b) => listCard(b, counts[b.book_id] || 1)).join('')}</div>`
          : `<div class="empty-box"><strong>这个书单还是空的</strong><span>在电脑端书单里添加书籍后会同步到这里。</span></div>`}
      </section>`;
    }).join('');
    app.innerHTML = `${topbar('booklists')}
      <main class="wrap">
        <div class="hero">
          <div>
            <h1>书单与梳理</h1>
            <p>${state.booklists.length} 个书单 · ${totalBooks} 本 · 简介与分章梳理只读展示</p>
          </div>
        </div>
        ${state.booklists.length ? `<div class="search-bar"><input id="listSearch" class="search" type="search" placeholder="搜索书名、作者、简介或分章内容…" autocomplete="off"></div>` : ''}
        ${sections || `<div class="empty-box"><strong>还没有书单</strong><span>电脑端添加书单并同步后会显示在这里。</span></div>`}
      </main>`;
  }

  // ---------------------------------------------------------------- 摘抄
  function renderExcerpts() {
    const groups = new Map();
    state.excerpts.forEach((e) => {
      const key = `${e.book_title || '未命名'}||${e.author || ''}`;
      if (!groups.has(key)) groups.set(key, { title: e.book_title || '未命名', author: e.author || '', items: [] });
      groups.get(key).items.push(e);
    });
    const groupList = Array.from(groups.values());
    const groupHtml = groupList.map((g) => `<section class="excerpt-group">
      <h2 class="excerpt-book">${esc(g.title)}${g.author ? `<span>${esc(g.author)}</span>` : ''}</h2>
      ${g.items.map((e) => {
        const metaBits = [];
        if (e.chapter_title) metaBits.push(e.chapter_title);
        else if (e.chapter_idx != null) metaBits.push(`第 ${(Number(e.chapter_idx) || 0) + 1} 章`);
        if (e.created_at) metaBits.push(e.created_at);
        const blob = [e.book_title, e.author, e.chapter_title, e.content].join(' ').toLowerCase();
        return `<article class="excerpt-card" data-search="${esc(blob)}">
          <blockquote>${esc(e.content || '')}</blockquote>
          <div class="meta">${esc(metaBits.join('　·　'))}</div>
        </article>`;
      }).join('')}
    </section>`).join('');
    app.innerHTML = `${topbar('excerpts')}
      <main class="wrap">
        <div class="hero">
          <div>
            <h1>阅读摘抄</h1>
            <p>在电脑阅读器里选中文字点「摘抄」，会自动同步到这里（${state.excerpts.length} 条）。</p>
          </div>
        </div>
        ${state.excerpts.length ? `<div class="search-bar"><input id="excerptSearch" class="search" type="search" placeholder="搜索摘抄、书名或章节…" autocomplete="off"></div>` : ''}
        ${state.excerpts.length ? groupHtml : `<div class="empty-box"><div class="empty-icon">“</div><strong>还没有摘抄</strong><span>电脑上读到喜欢的句子，选中后点阅读器里的「摘抄」，这里就会出现。</span></div>`}
      </main>`;
  }

  // ---------------------------------------------------------------- 设置
  function renderSettings() {
    const hasToken = !!state.token;
    app.innerHTML = `${topbar('settings')}
      <main class="wrap">
        <div class="hero">
          <div>
            <h1>设置</h1>
            <p>iPad 端只读；这里只需设置一次同步令牌，用来记录阅读进度。</p>
          </div>
        </div>
        <section class="settings-card">
          <h2>同步令牌</h2>
          <p>只保存在这台 iPad 的浏览器里，不会上传到别处。需要一个对 <b>${esc(cfg.owner)}/${esc(cfg.repo)}</b> 有 Contents 读写权限的 GitHub Fine-grained token。</p>
          <div class="field-row">
            <input id="tokenInput" type="password" autocomplete="off" spellcheck="false" placeholder="${hasToken ? '已保存（不显示）；粘贴新令牌可替换' : '粘贴 GitHub 令牌（github_pat_…）'}">
            <button class="btn-primary" data-action="save-token">保存</button>
            <button class="btn-secondary" data-action="check-token">检查连接</button>
          </div>
          <div class="conn-status" id="connStatus">${hasToken ? '已保存令牌。阅读进度会自动同步；断网时先存本机，联网后自动补传。' : '还没设置令牌：进度会先存在本机，设置令牌后自动同步。'}</div>
          ${hasToken ? `<div style="margin-top:10px"><button class="btn-secondary" data-action="clear-token">清除本机令牌</button></div>` : ''}
        </section>
        <section class="settings-card">
          <h2>同步范围</h2>
          <p>电脑端只会上传「正在读、还没读完」的电子书；读完后自动从云端删掉。书单简介、分章梳理和摘抄会一直保留。</p>
          <p class="kv"><b>阅读器：</b>${esc(cfg.owner)}/${esc(cfg.repo)} · ${esc(cfg.basePath || '')}</p>
          <p class="kv"><b>自动翻页：</b>只在 iPad 网页阅读器里，默认每 ${state.autoSec} 秒翻一页；读到本章末尾会接着翻下一章。</p>
          <p class="kv"><b>护眼底色：</b>中性纸灰 #d5d2c9；字号可在阅读器右上角 A− / A＋ 调整（当前 ${state.fontSize}px）。</p>
          <p class="kv"><b>离线阅读：</b>联网时打开过的书会自动缓存到本机（页面和分片）。上飞机前打开要看的书，等页脚显示“已存本机 · 断网可看”即可；断网时照样翻章、自动翻页，进度先存本机，落地联网后自动同步。</p>
        </section>
      </main>`;
  }

  // ---------------------------------------------------------------- GitHub 进度写入
  function ghHeaders() {
    return {
      'Authorization': `Bearer ${state.token}`,
      'Accept': 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
    };
  }
  async function ghErrorText(res) {
    let msg = '';
    try { const j = await res.json(); msg = j && j.message ? j.message : ''; } catch (e) {}
    if (res.status === 401) return '令牌无效或已过期';
    if (res.status === 403) return '权限不足或触发限流';
    if (res.status === 404) return '找不到文件或仓库';
    if (res.status === 409) return '版本冲突';
    return msg || `HTTP ${res.status}`;
  }
  function contentsUrl(path, withRef) {
    const p = String(path).split('/').map(encodeURIComponent).join('/');
    return `https://api.github.com/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}/contents/${p}?ref=${encodeURIComponent(cfg.branch)}&t=${Date.now()}${withRef === false ? '' : ''}`;
  }
  async function ghGetFile(path) {
    const res = await fetch(contentsUrl(path), { headers: ghHeaders(), cache: 'no-store' });
    if (res.status === 404) return { sha: null, data: null };
    if (!res.ok) throw new Error(await ghErrorText(res));
    const j = await res.json();
    let data = null;
    if (j && j.content) {
      try { data = JSON.parse(b64ToUtf8(j.content)); } catch (e) { data = null; }
    }
    return { sha: j ? j.sha : null, data };
  }
  async function ghPutFile(path, data, sha, message) {
    const body = {
      message: message || '更新阅读进度',
      content: utf8ToB64(JSON.stringify(data)),
      branch: cfg.branch,
    };
    if (sha) body.sha = sha;
    const res = await fetch(contentsUrl(path), {
      method: 'PUT',
      headers: Object.assign({ 'Content-Type': 'application/json' }, ghHeaders()),
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(await ghErrorText(res));
    return res.json();
  }

  function setReaderSync(text) {
    const el = $('#rSyncText');
    if (el) el.textContent = text || '';
  }
  function isOffline() { return navigator.onLine === false; }
  function pendingStatusText() {
    if (!state.token) return '未设置令牌 · 进度已存本机';
    if (isOffline()) return '待同步 · 联网后自动同步';
    return '待同步…';
  }

  function schedulePush(ms) {
    clearTimeout(state.pushTimer);
    if (!state.token) {
      if (state.pending.size) setReaderSync('未设置令牌 · 进度已存本机');
      return;
    }
    if (isOffline()) {
      if (state.pending.size) setReaderSync('待同步 · 联网后自动同步');
      return;
    }
    state.pushTimer = setTimeout(() => { flushPendingProgress(); }, ms == null ? 4000 : ms);
  }

  function scheduleSyncRetry() {
    clearTimeout(state.pushTimer);
    if (!state.pending.size || !state.token || isOffline()) return;
    const wait = state.syncBackoff ? Math.min(60, state.syncBackoff * 2) : 5;
    state.syncBackoff = wait;
    state.pushTimer = setTimeout(() => { flushPendingProgress(); }, wait * 1000);
  }

  // 把本机所有「待同步」进度一次合并写回云端；断网/失败时保留队列，联网后自动重试
  async function flushPendingProgress() {
    if (state.pushingAll) { state.pushAgain = true; return; }
    if (!state.token) {
      if (state.pending.size) setReaderSync('未设置令牌 · 进度已存本机');
      return;
    }
    const keys = Array.from(state.pending);
    if (!keys.length) return;
    if (isOffline()) {
      setReaderSync('待同步 · 联网后自动同步');
      return;
    }
    state.pushingAll = true;
    const snap = {};
    keys.forEach((k) => { if (state.progress[k]) snap[k] = Object.assign({}, state.progress[k]); });
    setReaderSync('同步进度中…');
    try {
      const remote = await ghGetFile('data/progress.json');
      const remoteBooks = (remote.data && remote.data.books) ? remote.data.books : {};
      const nextBooks = Object.assign({}, remoteBooks);
      let changed = false;
      keys.forEach((k) => {
        const localEntry = snap[k];
        if (!localEntry) return;
        const merged = pickNewer(remoteBooks[k], localEntry);
        nextBooks[k] = merged;
        if (JSON.stringify(merged) !== JSON.stringify(remoteBooks[k])) changed = true;
        const cur = state.progress[k];
        if (!cur || entryTs(merged) >= entryTs(cur)) state.progress[k] = merged;
      });
      if (changed) {
        await ghPutFile('data/progress.json', { books: nextBooks }, remote.sha,
          `阅读进度（${keys.length} 本）`);
      }
      // 只清掉推送期间没有继续变新的那些 key
      keys.forEach((k) => {
        const pushed = nextBooks[k];
        const cur = state.progress[k];
        if (!pushed) { state.pending.delete(k); return; }
        if (!cur || entryTs(cur) <= entryTs(pushed) || pushed.finished) state.pending.delete(k);
      });
      persistPending();
      persistLocalProgress();
      state.syncBackoff = 0;
      if (!state.pending.size) setReaderSync('已同步 ' + fmtHM(new Date()));
      if (state.pending.size) schedulePush(1000);
    } catch (err) {
      const msg = (err && err.message) ? err.message : '网络错误';
      setReaderSync('待同步 · ' + msg + '（会自动重试）');
      scheduleSyncRetry();
    } finally {
      state.pushingAll = false;
      if (state.pushAgain) { state.pushAgain = false; schedulePush(800); }
    }
  }

  // 兼容旧调用名
  function pushProgressNow() { return flushPendingProgress(); }

  function cleanToken(s) {
    // 去掉换行、空格、全角空格、零宽字符（从记事本/聊天窗口复制长令牌时常带进来）
    return String(s == null ? '' : s).replace(/[\s\u200b-\u200d\ufeff]+/g, '');
  }
  function tokenFormatHint(t) {
    if (/^github_pat_[A-Za-z0-9_]{60,}$/.test(t)) return '';
    if (/^ghp_[A-Za-z0-9]{30,}$/.test(t)) return '';
    if (!/^(github_pat_|ghp_)/.test(t)) return '令牌应以 github_pat_ 开头（或旧版 ghp_ 开头），看起来复制错了内容';
    return '令牌不完整（当前只有 ' + t.length + ' 个字符；完整 fine-grained 令牌通常是 93 位左右），请重新完整复制';
  }
  async function checkConnection() {
    const box = $('#connStatus');
    const input = $('#tokenInput');
    let token = state.token;
    if (input && input.value) token = cleanToken(input.value);
    if (!token) { if (box) box.textContent = '还没有填写令牌。'; return; }
    const fmt = tokenFormatHint(token);
    if (fmt) { if (box) box.textContent = '连接失败：' + fmt; return; }
    if (box) box.textContent = '正在检查连接…';
    try {
      const headers = {
        'Authorization': `Bearer ${token}`,
        'Accept': 'application/vnd.github+json',
      };
      const uRes = await fetch('https://api.github.com/user?t=' + Date.now(), { headers, cache: 'no-store' });
      if (!uRes.ok) throw new Error(await ghErrorText(uRes));
      const user = await uRes.json();
      const rRes = await fetch(`https://api.github.com/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}?t=${Date.now()}`, { headers, cache: 'no-store' });
      if (!rRes.ok) throw new Error(await ghErrorText(rRes));
      const repo = await rRes.json();
      if (box) box.textContent = `连接正常：${user.login} · ${repo.full_name}（${repo.private ? '私有' : '公开'}仓库）`;
    } catch (err) {
      if (box) box.textContent = '连接失败：' + ((err && err.message) || '网络错误');
    }
  }

  // ---------------------------------------------------------------- 离线缓存（飞机上也能看）
  const OFFLINE_CACHE = 'bm-book-reader-v1';
  let basePrimePromise = null;

  function normCacheUrl(rel) {
    const base = new URL('./', location.href);
    const u = new URL(rel || './', base);
    u.search = '';
    u.hash = '';
    return u.href;
  }
  function setOfflineText(text, R) {
    if (R && state.reader !== R) return;
    const el = $('#rOfflineText');
    if (el) el.textContent = text || '';
  }

  // 页面壳 + 公共数据（书单/摘抄/在读列表/进度）缓存一份，断网重开网页也能进
  function primeOfflineBase() {
    if (!('caches' in window)) return Promise.resolve();
    if (basePrimePromise) return basePrimePromise;
    basePrimePromise = (async () => {
      try {
        const cache = await caches.open(OFFLINE_CACHE);
        const rels = ['', 'index.html', 'style.css', 'app.js', 'config.js',
          'data/active_books.json', 'data/booklists.json', 'data/excerpts.json', 'data/progress.json'];
        for (const rel of rels) {
          try {
            const u = normCacheUrl(rel);
            const res = await fetch(u + '?t=' + Date.now(), { cache: 'no-store' });
            if (res && res.ok) await cache.put(u, res.clone());
          } catch (e) { /* 离线时跳过，保留旧缓存 */ }
        }
      } catch (e) { /* 浏览器不支持/存储配额不足时不影响看书 */ }
    })();
    return basePrimePromise;
  }

  // 打开一本书后，把它的 meta 和全部分片缓存到本机；之后断网/重开网页都能读
  async function cacheBookForOffline(book, R) {
    if (!('caches' in window) || !book || !book.id) return;
    if (R) {
      if (R.offlineTask) return R.offlineTask;
    }
    const task = (async () => {
      try {
        setOfflineText('准备离线缓存…', R);
        await primeOfflineBase();
        const cache = await caches.open(OFFLINE_CACHE);
        const metaKey = normCacheUrl(`data/books/${encodeURIComponent(book.id)}.json`);
        try {
          await cache.put(metaKey, new Response(JSON.stringify(book), {
            headers: { 'Content-Type': 'application/json; charset=utf-8' },
          }));
        } catch (e) {}
        const parts = [];
        const seen = new Set();
        (book.chapters || []).forEach((ch) => {
          if (ch.part && !seen.has(ch.part)) { seen.add(ch.part); parts.push(ch.part); }
        });
        if (!parts.length) { setOfflineText('已存本机 · 断网可看 ✓', R); return; }
        let done = 0;
        const total = parts.length;
        setOfflineText(`离线缓存 0/${total}…`, R);
        const queue = parts.slice();
        async function worker() {
          while (queue.length) {
            const part = queue.shift();
            const key = normCacheUrl(`data/books/${encodeURIComponent(book.id)}/${encodeURIComponent(part)}`);
            const hit = await cache.match(key);
            if (!hit) {
              const res = await fetch(key + '?t=' + Date.now(), { cache: 'no-store' });
              if (!res || !res.ok) throw new Error('HTTP ' + (res ? res.status : '错误'));
              await cache.put(key, res.clone());
            }
            done += 1;
            setOfflineText(`离线缓存 ${done}/${total}…`, R);
          }
        }
        await Promise.all([worker(), worker()]);
        setOfflineText('已存本机 · 断网可看 ✓', R);
      } catch (err) {
        setOfflineText(isOffline() ? '离线缓存未完成' : '离线缓存未完成（联网后重开本书）', R);
      }
    })();
    if (R) R.offlineTask = task;
    return task;
  }

  // ---------------------------------------------------------------- 阅读器
  function currentPercent() {
    const max = document.documentElement.scrollHeight - window.innerHeight;
    if (max <= 0) return 0;
    return round4(window.scrollY / max);
  }
  function nearBottom() {
    return (window.innerHeight + window.scrollY) >= (document.documentElement.scrollHeight - 8);
  }

  function readerShell(book) {
    const options = [10, 15, 30, 60].map((s) =>
      `<option value="${s}" ${Number(state.autoSec) === s ? 'selected' : ''}>每 ${s} 秒</option>`).join('');
    return `<div class="reader">
      <header class="reader-bar">
        <button data-action="reader-back">‹ 书库</button>
        <div class="reader-title">
          <div class="rt-book" id="rBookTitle"></div>
          <div class="rt-chap" id="rChapterTitle"></div>
        </div>
        <div class="reader-actions">
          <button data-action="toc-toggle">目录</button>
          <button data-action="font-dec" aria-label="缩小字号">A−</button>
          <button data-action="font-inc" aria-label="放大字号">A＋</button>
        </div>
      </header>
      <main class="reader-content" id="readerContent">
        <article class="chapter-body" id="chapterBody"></article>
        <div class="chapter-end">— 本章完 —</div>
      </main>
      <footer class="reader-foot">
        <div class="foot-left">
          <button data-action="prev-ch" id="prevBtn">上一章</button>
          <button data-action="next-ch" id="nextBtn">下一章</button>
        </div>
        <div class="foot-mid">
          <span id="rProgressText"></span>
          <span class="sync-line" id="rSyncText"></span>
          <span class="sync-line" id="rOfflineText"></span>
        </div>
        <div class="foot-right">
          <button data-action="auto-toggle" id="autoBtn">▶ 自动翻页</button>
          <select id="autoInterval" aria-label="自动翻页间隔">${options}</select>
        </div>
      </footer>
      <div id="tocLayer" hidden>
        <div class="toc-backdrop" data-action="toc-close"></div>
        <aside class="toc-panel">
          <div class="toc-head"><span>目录</span><button data-action="toc-close">收起</button></div>
          <div class="toc-list" id="tocList"></div>
        </aside>
      </div>
    </div>`;
  }

  function fillToc() {
    const R = state.reader;
    const box = $('#tocList');
    if (!R || !box) return;
    box.innerHTML = (R.book.chapters || []).map((c, i) =>
      `<button class="toc-item" data-action="toc-jump" data-idx="${i}">
        <span class="toc-idx">${i + 1}</span>${esc(c.title || ('第 ' + (i + 1) + ' 节'))}
      </button>`).join('');
  }
  function updateTocActive() {
    const R = state.reader;
    if (!R) return;
    $$('.toc-item').forEach((el) => {
      el.classList.toggle('active', Number(el.dataset.idx) === R.idx);
    });
  }
  function toggleToc(force) {
    const layer = $('#tocLayer');
    if (!layer) return;
    const show = typeof force === 'boolean' ? force : layer.hidden;
    layer.hidden = !show;
    if (show) {
      const active = $('.toc-item.active');
      if (active && active.scrollIntoView) active.scrollIntoView({ block: 'center' });
    }
  }

  function updateNavButtons() {
    const R = state.reader;
    if (!R) return;
    const total = (R.book.chapters || []).length;
    const prev = $('#prevBtn'), next = $('#nextBtn');
    if (prev) prev.disabled = R.idx <= 0;
    if (next) next.disabled = R.idx >= total - 1;
  }

  function updateProgressText() {
    const R = state.reader;
    if (!R) return;
    const total = (R.book.chapters || []).length;
    const el = $('#rProgressText');
    if (el) el.textContent = `第 ${R.idx + 1}/${total} 章 · 本章 ${Math.round((R.percent || 0) * 100)}%`;
    updateNavButtons();
    updateTocActive();
  }

  function updateAutoBtn() {
    const R = state.reader;
    const btn = $('#autoBtn');
    if (!R || !btn) return;
    btn.classList.toggle('active', !!R.autoOn);
    btn.textContent = R.autoOn ? '⏸ 暂停' : (R.wasAutoPaused ? '▶ 继续' : '▶ 自动翻页');
  }

  async function loadChapterHtml(R, ch) {
    if (ch.html !== undefined && ch.html !== null) return ch.html;
    const part = ch.part;
    if (!part) return '<p>（这一章没有文字）</p>';
    let cache = R.partCache.get(part);
    if (!cache) {
      const url = `data/books/${encodeURIComponent(R.book.id)}/${encodeURIComponent(part)}?t=${Date.now()}`;
      const res = await fetch(url, { cache: 'no-store' });
      if (!res.ok) throw new Error(`分片 ${part} 读取失败（HTTP ${res.status}）`);
      const j = await res.json();
      cache = new Map();
      (j.chapters || []).forEach((c) => cache.set(c.i, c.html));
      R.partCache.set(part, cache);
    }
    const val = cache.get(ch.i);
    return val != null ? val : '<p>（这一章没有文字）</p>';
  }

  function prefetchNearbyPart(R, idx) {
    const chapters = R.book.chapters || [];
    for (let j = idx + 1; j < Math.min(chapters.length, idx + 4); j++) {
      const ch = chapters[j];
      if (ch.part && !R.partCache.has(ch.part)) {
        const part = ch.part;
        const url = `data/books/${encodeURIComponent(R.book.id)}/${encodeURIComponent(part)}?t=${Date.now()}`;
        fetch(url, { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).then((data) => {
          if (!data) return;
          const m = new Map();
          (data.chapters || []).forEach((c) => m.set(c.i, c.html));
          R.partCache.set(part, m);
        }).catch(() => {});
        break;
      }
    }
  }

  async function renderChapter(idx, percent, opts) {
    const R = state.reader;
    opts = opts || {};
    if (!R || !R.book) return;
    const chapters = R.book.chapters || [];
    if (!chapters.length) return;
    idx = clamp(Number(idx) || 0, 0, chapters.length - 1);
    percent = clamp(Number(percent) || 0, 0, 1);
    const ch = chapters[idx];
    R.renderSeq = (R.renderSeq || 0) + 1;
    const seq = R.renderSeq;
    R.idx = idx;
    R.percent = percent;
    R.restoring = true;
    R.finishedNotified = !!(state.progress[R.book.key] && state.progress[R.book.key].finished);
    const bt = $('#rBookTitle'), ct = $('#rChapterTitle');
    if (bt) bt.textContent = (R.book.title || '未命名') + (R.book.author ? ' · ' + R.book.author : '');
    if (ct) ct.textContent = ch.title || `第 ${idx + 1} 节`;
    document.title = `${R.book.title || '阅读'} · ${ch.title || ''}`;
    updateProgressText();
    let html;
    if (ch.html !== undefined && ch.html !== null) {
      html = ch.html;
    } else {
      const loadingBody = $('#chapterBody');
      if (loadingBody) loadingBody.innerHTML = '<p style="text-indent:0;color:#767167;text-align:center">正在载入本章…</p>';
      try {
        html = await loadChapterHtml(R, ch);
      } catch (err) {
        if (seq !== R.renderSeq) return;
        if (loadingBody) loadingBody.innerHTML = `<p>（这一章载入失败：${esc(err.message || '网络错误')}）</p>`;
        R.restoring = false;
        return;
      }
      if (seq !== R.renderSeq || state.reader !== R) return;
    }
    const body = $('#chapterBody');
    if (body) body.innerHTML = html || '<p>（这一章没有文字）</p>';
    window.scrollTo(0, 0);
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (seq !== R.renderSeq || state.reader !== R) return;
        const max = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
        window.scrollTo(0, Math.round(max * percent));
        R.restoring = false;
        R.percent = currentPercent();
        updateProgressText();
        saveLocalProgress({ pushDelay: opts.initial ? 3000 : 1200 });
      });
    });
    prefetchNearbyPart(R, idx);
    if (R.autoOn) scheduleAutoTurn();
  }

  function saveLocalProgress(opts) {
    const R = state.reader;
    if (!R || !R.book) return;
    opts = opts || {};
    const key = R.book.key;
    const old = state.progress[key] || {};
    const pct = R.restoring ? clamp(Number(R.percent) || 0, 0, 1) : currentPercent();
    R.percent = pct;
    // 打开书时恢复到的位置和本机记录一样：不刷新时间戳，避免离线只翻开没读就覆盖电脑端更新的进度
    if (opts.initial && old && old.spine === R.idx && Math.abs(Number(old.yview || 0) - round4(pct)) < 0.002
        && !!old.finished === !!(old.finished || opts.finished)) {
      setReaderSync(pendingStatusText());
      return;
    }
    const entry = {
      spine: R.idx,
      yview: round4(pct),
      updated: fmtLocal(new Date()),
      ts: Date.now(),
      finished: !!(old.finished || opts.finished),
      device: 'ipad',
    };
    state.progress[key] = entry;
    // 先落本机：断网、关网页、切后台都不会丢
    persistLocalProgress();
    markPending(key);
    setReaderSync(pendingStatusText());
    schedulePush(opts.pushDelay == null ? 4000 : opts.pushDelay);
  }

  function markFinished() {
    const R = state.reader;
    if (!R || !R.book) return;
    const existing = state.progress[R.book.key] || {};
    if (R.finishedNotified || existing.finished) { R.finishedNotified = true; return; }
    R.finishedNotified = true;
    saveLocalProgress({ finished: true, pushDelay: 0 });
    if (R.autoOn) {
      R.autoOn = false;
      clearTimeout(R.autoTimer);
      updateAutoBtn();
    }
    toast(`已读完《${R.book.title || ''}》 · 电脑同步后会从云端移除`, 3200);
  }

  function onReaderScroll() {
    const R = state.reader;
    if (!R || !R.book || R.restoring) return;
    if (R.scrollRaf) return;
    R.scrollRaf = requestAnimationFrame(() => {
      R.scrollRaf = null;
      if (!state.reader) return;
      const pct = currentPercent();
      R.percent = pct;
      updateProgressText();
      saveLocalProgress({ pushDelay: 4000 });
      if (R.idx === (R.book.chapters || []).length - 1 && nearBottom() && window.scrollY > 0) {
        markFinished();
      }
    });
  }

  function changeFontSize(delta) {
    const R = state.reader;
    if (!R) return;
    const before = currentPercent();
    state.fontSize = clamp(state.fontSize + delta, 16, 30);
    localStorage.setItem('bm_font_size', String(state.fontSize));
    applyFontSize();
    R.restoring = true;
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        const max = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
        window.scrollTo(0, Math.round(max * before));
        R.restoring = false;
        R.percent = currentPercent();
        updateProgressText();
        saveLocalProgress({ pushDelay: 3000 });
      });
    });
  }

  function pauseAuto(silent) {
    const R = state.reader;
    if (!R || !R.autoOn) return;
    R.autoOn = false;
    R.wasAutoPaused = true;
    clearTimeout(R.autoTimer);
    updateAutoBtn();
    if (!silent) toast('已暂停自动翻页，点「▶ 继续」接着翻');
  }

  function scheduleAutoTurn() {
    const R = state.reader;
    if (!R) return;
    clearTimeout(R.autoTimer);
    if (!R.autoOn) return;
    R.autoTimer = setTimeout(autoTurn, Math.max(1, Number(R.autoSec) || 30) * 1000);
  }

  function advanceAutoChapter() {
    const R = state.reader;
    if (!R || !R.book) return;
    const total = (R.book.chapters || []).length;
    if (R.idx < total - 1) {
      renderChapter(R.idx + 1, 0, { auto: true });
    } else {
      markFinished();
      R.autoOn = false;
      clearTimeout(R.autoTimer);
      updateAutoBtn();
    }
  }

  function autoTurn() {
    const R = state.reader;
    if (!R || !R.autoOn || !R.book) return;
    if (nearBottom()) {
      advanceAutoChapter();
      if (R.autoOn) scheduleAutoTurn();
      return;
    }
    window.scrollBy({ top: Math.max(120, Math.round(window.innerHeight * 0.86)), behavior: 'smooth' });
    R.autoTimer = setTimeout(() => {
      if (!R || !R.autoOn || state.reader !== R) return;
      if (nearBottom()) advanceAutoChapter();
      if (R.autoOn) scheduleAutoTurn();
    }, 950);
  }

  function toggleAuto() {
    const R = state.reader;
    if (!R) return;
    if (R.autoOn) {
      pauseAuto(false);
      return;
    }
    R.autoOn = true;
    R.wasAutoPaused = false;
    updateAutoBtn();
    toast(`自动翻页：每 ${R.autoSec} 秒一页，章末接着翻下一章`);
    scheduleAutoTurn();
  }

  function bindReaderEvents() {
    const content = $('#readerContent');
    if (!content) return;
    const pause = () => {
      if (state.reader && state.reader.autoOn) pauseAuto(false);
    };
    content.addEventListener('pointerdown', pause, { passive: true });
    content.addEventListener('touchstart', pause, { passive: true });
    content.addEventListener('wheel', pause, { passive: true });
  }

  function closeReaderState() {
    const R = state.reader;
    if (R) {
      try { saveLocalProgress({ pushDelay: 0 }); } catch (e) {}
      clearTimeout(R.autoTimer);
      clearTimeout(R.pushTimer);
      R.autoOn = false;
      state.reader = null;
    }
    document.body.classList.remove('reading');
  }

  async function viewReader(id) {
    closeReaderState();
    document.body.classList.add('reading');
    app.innerHTML = '<div class="reader-loading">正在打开这本书…</div>';
    await loadProgressFresh();
    let book = null;
    try {
      const res = await fetch(`data/books/${encodeURIComponent(id)}.json?t=${Date.now()}`, { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      book = await res.json();
      } catch (err) {
        app.innerHTML = `<div class="read-error"><h2>这本书暂时打不开</h2><p>可能已经读完并从云端移除了、还没同步完成，或者飞行模式下这本书之前没有联网打开过（本机还没有离线副本）。\n${esc(err.message || '')}</p><p><a href="#/" style="text-decoration:underline">返回书库</a></p></div>`;
        return;
      }
    const chapters = book.chapters || [];
    if (!chapters.length) {
      app.innerHTML = '<div class="read-error"><h2>这本书没有可读的章节</h2><p><a href="#/" style="text-decoration:underline">返回书库</a></p></div>';
      return;
    }
    const R = {
      book,
      idx: 0,
      percent: 0,
      autoOn: false,
      wasAutoPaused: false,
      autoTimer: null,
      autoSec: Number(state.autoSec) || 30,
      pushTimer: null,
      pushing: false,
      pushPending: false,
      scrollRaf: null,
      restoring: false,
      finishedNotified: false,
      partCache: new Map(),
      renderSeq: 0,
    };
    state.reader = R;
    app.innerHTML = readerShell(book);
    fillToc();
    bindReaderEvents();
    const entry = state.progress[book.key];
    let startIdx = 0, startPct = 0;
    if (entry && !entry.finished) {
      startIdx = clamp(Number(entry.spine) || 0, 0, chapters.length - 1);
      startPct = clamp(Number(entry.yview) || 0, 0, 1);
    }
    updateAutoBtn();
    if (!state.token) setReaderSync('未设置令牌 · 进度已存本机');
    renderChapter(startIdx, startPct, { initial: true });
    // 趁有网把整本书缓存到本机（后台进行，不影响当前阅读）
    try { cacheBookForOffline(book, R); } catch (e) {}
  }

  // ---------------------------------------------------------------- 路由与交互
  async function route() {
    const h = location.hash || '#/';
    if (h.indexOf('#/reader/') === 0) {
      const id = decodeURIComponent(h.slice('#/reader/'.length));
      await viewReader(id);
      return;
    }
    if (state.reader) closeReaderState();
    document.body.classList.remove('reading');
    if (!state.loaded) {
      app.innerHTML = '<div class="reader-loading">正在打开书架…</div>';
      await loadAll();
    }
    window.scrollTo(0, 0);
    if (h.indexOf('#/booklists') === 0) renderBooklists();
    else if (h.indexOf('#/excerpts') === 0) renderExcerpts();
    else if (h.indexOf('#/settings') === 0) renderSettings();
    else renderHome();
  }

  function filterCards(sel, query) {
    const terms = String(query || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
    $$(sel).forEach((card) => {
      const blob = card.dataset.search || '';
      card.hidden = terms.length > 0 && !terms.every((t) => blob.indexOf(t) >= 0);
    });
  }

  function handleAction(action, el) {
    const R = state.reader;
    switch (action) {
      case 'refresh-data':
        loadAll().then(() => { route(); toast('已刷新'); });
        break;
      case 'save-token': {
        const inp = $('#tokenInput');
        const val = cleanToken(inp ? inp.value : '');
        if (!val) { toast('先粘贴 GitHub 令牌'); break; }
        const fmt = tokenFormatHint(val);
        if (fmt) { toast(fmt, 3600); break; }
        state.token = val;
        localStorage.setItem('bm_ipad_token', val);
        if (inp) { inp.value = ''; inp.placeholder = '已保存（不显示）；粘贴新令牌可替换'; }
        const box = $('#connStatus');
        if (box) box.textContent = '令牌已保存到这台设备；阅读进度会自动写回云端，断网期间的进度也会自动补传。';
        if (R) setReaderSync('已启用进度同步');
        state.syncBackoff = 0;
        if (state.pending.size) flushPendingProgress();
        toast('令牌已保存');
        break;
      }
      case 'clear-token':
        state.token = '';
        localStorage.removeItem('bm_ipad_token');
        renderSettings();
        toast('已清除本机令牌');
        break;
      case 'check-token':
        checkConnection();
        break;
      case 'reader-back':
        if (R) saveLocalProgress({ pushDelay: 0 });
        location.hash = '#/';
        break;
      case 'toc-toggle':
        toggleToc();
        break;
      case 'toc-close':
        toggleToc(false);
        break;
      case 'toc-jump': {
        const idx = Number(el.dataset.idx);
        toggleToc(false);
        if (R) renderChapter(idx, 0);
        break;
      }
      case 'font-dec':
        changeFontSize(-1);
        break;
      case 'font-inc':
        changeFontSize(1);
        break;
      case 'prev-ch':
        if (R && R.idx > 0) renderChapter(R.idx - 1, 0);
        break;
      case 'next-ch':
        if (R) {
          if (R.idx < (R.book.chapters || []).length - 1) renderChapter(R.idx + 1, 0);
          else toast('已经是最后一章');
        }
        break;
      case 'auto-toggle':
        toggleAuto();
        break;
      default:
        break;
    }
  }

  document.addEventListener('click', (e) => {
    const el = e.target.closest('[data-action]');
    if (!el) return;
    e.preventDefault();
    handleAction(el.dataset.action, el);
  });

  document.addEventListener('input', (e) => {
    if (e.target.id === 'listSearch') filterCards('.list-card', e.target.value);
    else if (e.target.id === 'excerptSearch') filterCards('.excerpt-card', e.target.value);
  });

  document.addEventListener('change', (e) => {
    if (e.target.id === 'autoInterval') {
      const v = Number(e.target.value) || 30;
      state.autoSec = v;
      localStorage.setItem('bm_auto_sec', String(v));
      if (state.reader) {
        state.reader.autoSec = v;
        if (state.reader.autoOn) {
          scheduleAutoTurn();
          toast(`自动翻页间隔改为每 ${v} 秒`);
        }
      }
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      const layer = $('#tocLayer');
      if (layer && !layer.hidden) toggleToc(false);
    }
  });

  window.addEventListener('scroll', onReaderScroll, { passive: true });
  window.addEventListener('hashchange', () => { route(); });
  window.addEventListener('offline', () => {
    if (state.pending.size) setReaderSync('待同步 · 联网后自动同步');
  });
  window.addEventListener('online', () => {
    state.syncBackoff = 0;
    if (state.pending.size) {
      if (state.reader) setReaderSync('网络已恢复 · 同步进度中…');
      flushPendingProgress();
    }
  });
  window.addEventListener('pageshow', () => {
    if (state.pending.size && state.token && !isOffline()) flushPendingProgress();
  });
  window.addEventListener('focus', () => {
    if (state.pending.size && state.token && !isOffline() && !state.pushingAll) {
      schedulePush(500);
    }
  });
  window.addEventListener('pagehide', () => {
    if (state.reader) {
      try { saveLocalProgress({ pushDelay: 0 }); } catch (e) {}
    }
    if (state.pending.size && state.token && !isOffline()) { try { flushPendingProgress(); } catch (e) {} }
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      if (state.reader) {
        try { saveLocalProgress({ pushDelay: 0 }); } catch (e) {}
      }
      if (state.pending.size && state.token && !isOffline()) { try { flushPendingProgress(); } catch (e) {} }
    } else if (state.pending.size && state.token && !isOffline()) {
      state.syncBackoff = 0;
      flushPendingProgress();
    }
  });

  // 注册 Service Worker：把页面壳和缓存过的书在断网时也能打开
  if ('serviceWorker' in navigator) {
    const regSW = () => {
      navigator.serviceWorker.register('./sw.js', { scope: './' }).catch(() => {});
    };
    if (document.readyState === 'complete') regSW();
    else window.addEventListener('load', regSW);
  }

  applyFontSize();
  if (!location.hash) location.hash = '#/';
  route();
})();
