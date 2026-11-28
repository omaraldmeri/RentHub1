'use strict';
(() => {
  // ============ إعدادات ============
  const DEFAULT_CC = '962'; // مفتاح الدولة الافتراضي لروابط واتساب (الأردن). غيّره حسب بلدك.
  const MAX_MEDIA = 12;

  // ============ أدوات عامة ============
  const $ = (s, r = document) => r.querySelector(s);
  let lang = localStorage.getItem('lang') || 'ar';
  const t = (k) => (I18N[lang] && I18N[lang][k]) ?? I18N.ar[k] ?? k;
  let token = localStorage.getItem('token') || '';
  let me = null;
  let meta = { categories: [], units: [], currencies: [] };
  let unread = 0;

  function h(tag, props, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else if (k === 'value' || k === 'checked' || k === 'disabled' || k === 'selected') el[k] = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
    const add = (c) => {
      if (c == null || c === false) return;
      if (Array.isArray(c)) return c.forEach(add);
      el.append(c instanceof Node ? c : document.createTextNode(String(c)));
    };
    kids.forEach(add);
    return el;
  }

  // append آمن: يتجاهل null/false بدل ما يكتب "null" كنص
  function add(parent, ...kids) {
    for (const k of kids.flat()) if (k != null && k !== false) parent.append(k instanceof Node ? k : document.createTextNode(String(k)));
    return parent;
  }

  class ApiError extends Error {
    constructor(code, message, status, field) { super(message || code); this.code = code; this.status = status; this.field = field; }
  }
  async function api(path, { method = 'GET', body } = {}) {
    const headers = {};
    if (token) headers.Authorization = 'Bearer ' + token;
    if (body) headers['Content-Type'] = 'application/json';
    let res;
    try { res = await fetch('/api' + path, { method, headers, body: body ? JSON.stringify(body) : undefined }); }
    catch { throw new ApiError('network'); }
    let data = {};
    try { data = await res.json(); } catch { /* ignore */ }
    if (!res.ok) {
      if (res.status === 401 && token && data.error === 'unauthorized') clearSession();
      throw new ApiError(data.error || 'server_error', data.message, res.status, data.field);
    }
    return data;
  }
  function errMsg(e) {
    if (!(e instanceof ApiError)) return t('err_server_error');
    if (e.code === 'validation') return t('err_validation') + (e.message ? ' — ' + e.message : '');
    const m = I18N[lang]['err_' + e.code];
    return m || e.message || t('err_server_error');
  }

  function toast(msg, type = '') {
    const el = h('div', { class: 'toast ' + type }, msg);
    $('#toasts').append(el);
    setTimeout(() => el.remove(), 3800);
  }

  const catById = (id) => meta.categories.find((c) => c.id === id) || { id, ar: id, en: id, icon: '📦' };
  const catName = (id) => catById(id)[lang === 'ar' ? 'ar' : 'en'];
  const nf = () => new Intl.NumberFormat(lang === 'ar' ? 'ar-u-nu-latn' : 'en');
  const CUR_AR = { JOD: 'د.أ', SAR: 'ر.س', AED: 'د.إ', KWD: 'د.ك', QAR: 'ر.ق', EGP: 'ج.م', USD: '$', EUR: '€' };
  const money = (v, cur) => `${nf().format(v)} ${lang === 'ar' ? CUR_AR[cur] || cur : cur}`;
  const unitLabel = (u) => t('per_' + u);
  const initial = (n) => (n || '?').trim().charAt(0).toUpperCase();
  function timeAgo(ts) {
    const s = Math.round((Date.now() - ts) / 1000);
    const rtf = new Intl.RelativeTimeFormat(lang === 'ar' ? 'ar' : 'en', { numeric: 'auto' });
    if (s < 60) return t('now');
    if (s < 3600) return rtf.format(-Math.floor(s / 60), 'minute');
    if (s < 86400) return rtf.format(-Math.floor(s / 3600), 'hour');
    if (s < 86400 * 30) return rtf.format(-Math.floor(s / 86400), 'day');
    return rtf.format(-Math.floor(s / (86400 * 30)), 'month');
  }
  const clock = (ts) => new Date(ts).toLocaleTimeString(lang === 'ar' ? 'ar-u-nu-latn' : 'en', { hour: '2-digit', minute: '2-digit' });
  const waLink = (phone) => {
    let d = String(phone).replace(/[^\d+]/g, '');
    if (d.startsWith('+')) d = d.slice(1);
    else if (d.startsWith('00')) d = d.slice(2);
    else if (d.startsWith('0')) d = DEFAULT_CC + d.slice(1);
    return 'https://wa.me/' + d;
  };
  const qs = (o) => new URLSearchParams(Object.entries(o).filter(([, v]) => v !== '' && v != null)).toString();

  // ============ الجلسة ============
  function setSession(tok, user) {
    token = tok; me = user;
    localStorage.setItem('token', tok);
    connectStream(); refreshUnread(); renderChrome();
  }
  function clearSession() {
    token = ''; me = null; unread = 0;
    localStorage.removeItem('token');
    if (es) { es.close(); es = null; }
    renderChrome();
  }
  function requireLogin() {
    if (me) return true;
    toast(t('login_needed'), 'err');
    location.hash = '#/login?next=' + encodeURIComponent(location.hash.slice(1) || '/');
    return false;
  }

  // ============ الدردشة الفورية (SSE) ============
  let es = null, chatCtx = null, esTimer = null;
  async function connectStream() {
    if (!token || es) return;
    try {
      const { ticket } = await api('/stream-ticket', { method: 'POST' });
      es = new EventSource('/api/stream?ticket=' + ticket);
      es.addEventListener('chat', (e) => onChat(JSON.parse(e.data)));
      es.addEventListener('read', () => { if (chatCtx) chatCtx.refreshList(); });
      es.onerror = () => {
        if (es) es.close(); es = null;
        clearTimeout(esTimer);
        esTimer = setTimeout(connectStream, 4000);
      };
    } catch { es = null; clearTimeout(esTimer); esTimer = setTimeout(connectStream, 6000); }
  }
  function onChat(p) {
    const mine = p.message.sender_id === me?.id;
    if (chatCtx) chatCtx.refreshList();
    if (chatCtx && chatCtx.id === p.conversation_id) { chatCtx.append(p.message); if (!mine) chatCtx.markRead(); return; }
    if (!mine) {
      unread++; renderBadges();
      toast(`${t('new_message')} ${p.from_name}: ${p.message.body || (p.message.media_type === 'video' ? t('video') : t('photo'))}`.slice(0, 120));
    }
  }
  async function refreshUnread() {
    if (!token) return;
    try { unread = (await api('/unread')).count; renderBadges(); } catch { /* ignore */ }
  }

  // ============ الهيكل العام (الشريط العلوي والسفلي) ============
  function renderBadges() {
    document.querySelectorAll('.js-badge').forEach((b) => { b.textContent = unread > 99 ? '99+' : unread; b.hidden = !unread; });
  }
  function renderChrome() {
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
    document.querySelectorAll('[data-i18n-ph]').forEach((i) => { i.placeholder = t(i.dataset.i18nPh); });
    $('#langBtn').textContent = t('lang_switch');
    $('#installBtn').textContent = t('install_app');
    const nav = $('#topnav'); nav.textContent = '';
    const badge = () => h('span', { class: 'badge js-badge', hidden: true });
    if (me) {
      nav.append(
        h('a', { class: 'btn btn-accent btn-sm', href: '#/new' }, '➕ ' + t('add_ad')),
        h('a', { class: 'navlink hide-m', href: '#/chats' }, '💬 ' + t('chats'), badge()),
        h('a', { class: 'navlink hide-m', href: '#/favorites' }, '❤ ' + t('favorites')),
        h('a', { class: 'navlink hide-m', href: '#/my' }, t('my_ads')),
        h('a', { class: 'navlink hide-m', href: '#/profile' }, '👤 ' + me.name.split(' ')[0]),
      );
    } else {
      nav.append(
        h('a', { class: 'btn btn-accent btn-sm', href: '#/new' }, '➕ ' + t('add_ad')),
        h('a', { class: 'navlink', href: '#/login' }, t('login')),
        h('a', { class: 'btn btn-ghost btn-sm hide-m', href: '#/register' }, t('register')),
      );
    }
    const tb = $('#tabbar'); tb.textContent = '';
    const tab = (href, ic, label, extra = '', withBadge = false) => h('a', { href, class: extra, 'data-tab': href }, h('span', { class: 'ti' }, ic), h('span', null, label), withBadge ? badge() : null);
    tb.append(
      tab('#/', '🏠', t('home')), tab('#/browse', '🔍', t('browse')), tab('#/new', '+', t('add_ad'), 'plus'),
      me ? tab('#/chats', '💬', t('chats'), '', true) : tab('#/login', '💬', t('chats')),
      me ? tab('#/profile', '👤', t('account')) : tab('#/login', '👤', t('login')),
    );
    renderBadges(); markTab();
  }
  function markTab() {
    const cur = location.hash || '#/';
    document.querySelectorAll('#tabbar a').forEach((a) => {
      const href = a.dataset.tab;
      a.classList.toggle('on', href === '#/' ? cur === '#/' || cur === '' : cur.startsWith(href));
    });
  }

  // ============ مكوّنات مشتركة ============
  const appEl = $('#app');
  let viewId = 0;
  function setView(node) { appEl.textContent = ''; appEl.append(node); window.scrollTo(0, 0); }
  const spinner = () => h('div', { class: 'spinner', role: 'status', 'aria-label': t('loading') });
  const field = (label, input) => h('div', { class: 'field' }, h('label', null, label), input);
  function select(options, value, props = {}) {
    const s = h('select', props, options.map(([v, l]) => h('option', { value: v, selected: String(v) === String(value) }, l)));
    s.value = value ?? '';
    return s;
  }
  const catOptions = (withAll) => [...(withAll ? [['', t('all_cats')]] : []), ...meta.categories.map((c) => [c.id, `${c.icon} ${c[lang === 'ar' ? 'ar' : 'en']}`])];
  const unitOptions = (withAny) => [...(withAny ? [['', t('any')]] : []), ...meta.units.map((u) => [u, unitLabel(u)])];

  function listingCard(l, extra) {
    const fav = h('button', { class: 'favbtn' + (l.is_fav ? ' on' : ''), type: 'button', 'aria-label': t('favorites'), title: t('favorites') }, l.is_fav ? '♥' : '♡');
    fav.addEventListener('click', async (e) => {
      e.preventDefault(); e.stopPropagation();
      if (!requireLogin()) return;
      try { const r = await api(`/listings/${l.id}/favorite`, { method: 'POST' }); l.is_fav = r.is_fav; fav.classList.toggle('on', r.is_fav); fav.textContent = r.is_fav ? '♥' : '♡'; }
      catch (err) { toast(errMsg(err), 'err'); }
    });
    return h('div', { class: 'lcard' },
      h('a', { class: 'cardlink', href: '#/listing/' + l.id },
        h('div', { class: 'img' },
          l.cover ? h('img', { src: l.cover, alt: l.title, loading: 'lazy' }) : catById(l.category).icon,
          l.status !== 'available' ? h('span', { class: 'tag ' + l.status }, t('status_' + l.status)) : h('span', { class: 'tag' }, catName(l.category)),
          l.has_video ? h('span', { class: 'vid' }, '▶ ' + t('video').replace('🎬 ', '')) : null),
        h('div', { class: 'body' },
          h('div', { class: 'price' }, money(l.price, l.currency), ' ', h('small', null, unitLabel(l.price_unit))),
          h('div', { class: 't' }, l.title),
          h('div', { class: 'meta' }, h('span', null, '📍 ' + l.city), h('span', null, timeAgo(l.created_at))))),
      fav, extra || null);
  }
  const cardsGrid = (items) => h('div', { class: 'grid' }, items.map((l) => listingCard(l)));

  // ============ الصفحة الرئيسية ============
  async function pageHome() {
    const id = ++viewId;
    const q = h('input', { type: 'search', placeholder: t('search_ph'), 'aria-label': t('search') });
    const cat = select(catOptions(true), '');
    const hero = h('section', { class: 'hero' },
      h('h1', null, t('hero_title')), h('p', null, t('hero_sub')),
      h('form', { class: 'herosearch', onsubmit: (e) => { e.preventDefault(); location.hash = '#/browse?' + qs({ q: q.value.trim(), category: cat.value }); } },
        q, cat, h('button', { class: 'btn btn-accent', type: 'submit' }, '🔍 ' + t('search'))));
    const latest = h('div', null, spinner());
    setView(h('div', null,
      hero,
      h('h2', { class: 'sec' }, t('categories')),
      h('div', { class: 'cats' }, meta.categories.map((c) => h('a', { class: 'cat', href: '#/browse?category=' + c.id }, h('span', { class: 'ic' }, c.icon), c[lang === 'ar' ? 'ar' : 'en']))),
      h('h2', { class: 'sec' }, t('latest'), h('a', { href: '#/browse' }, t('see_all') + ' ›')),
      latest));
    try {
      const r = await api('/listings');
      if (id !== viewId) return;
      latest.textContent = '';
      latest.append(r.items.length ? cardsGrid(r.items) : h('p', { class: 'muted' }, t('no_results')));
    } catch (e) { latest.textContent = errMsg(e); }
  }

  // ============ التصفح والبحث ============
  async function pageBrowse(query) {
    const id = ++viewId;
    const f = {
      q: h('input', { type: 'search', value: query.q || '' }),
      category: select(catOptions(true), query.category || ''),
      city: h('input', { value: query.city || '' }),
      min: h('input', { type: 'number', min: 0, value: query.min || '' }),
      max: h('input', { type: 'number', min: 0, value: query.max || '' }),
      unit: select(unitOptions(true), query.unit || ''),
      sort: select([['', t('sort_new')], ['price_asc', t('sort_price_asc')], ['price_desc', t('sort_price_desc')], ['popular', t('sort_popular')]], query.sort || ''),
    };
    const apply = (e) => {
      e && e.preventDefault();
      location.hash = '#/browse?' + qs(Object.fromEntries(Object.entries(f).map(([k, el]) => [k, el.value.trim()])));
    };
    const form = h('form', { class: 'filters', onsubmit: apply },
      field(t('search'), f.q), field(t('category'), f.category), field(t('city'), f.city), field(t('min_price'), f.min),
      field(t('max_price'), f.max), field(t('unit'), f.unit), field(t('sort'), f.sort),
      h('div', { class: 'field', style: { justifyContent: 'flex-end' } }, h('button', { class: 'btn', type: 'submit' }, '🔍 ' + t('search'))));
    ['category', 'unit', 'sort'].forEach((k) => f[k].addEventListener('change', () => apply()));
    const resbar = h('div', { class: 'resbar' });
    const list = h('div', null, spinner());
    const more = h('div', { class: 'pager' });
    setView(h('div', null, form, resbar, list, more));

    let page = 1;
    const base = Object.fromEntries(['q', 'category', 'city', 'min', 'max', 'unit', 'sort'].map((k) => [k, query[k] || '']));
    async function load() {
      try {
        const r = await api('/listings?' + qs({ ...base, page }));
        if (id !== viewId) return;
        if (page === 1) {
          list.textContent = '';
          resbar.textContent = '';
          add(resbar, h('span', null, `${nf().format(r.total)} ${t('results')}`),
            Object.values(base).some(Boolean) ? h('a', { href: '#/browse' }, t('reset')) : null);
          if (!r.items.length) { list.append(h('p', { class: 'muted' }, t('no_results'))); }
          else list.append(h('div', { class: 'grid' }));
        }
        const grid = list.querySelector('.grid');
        if (grid) r.items.forEach((l) => grid.append(listingCard(l)));
        more.textContent = '';
        if (r.page < r.pages) more.append(h('button', { class: 'btn btn-ghost', onclick: () => { page++; load(); } }, t('load_more')));
      } catch (e) { list.textContent = errMsg(e); }
    }
    load();
  }

  // ============ تفاصيل الإعلان ============
  async function pageListing(idParam) {
    const id = ++viewId;
    setView(spinner());
    let l;
    try { l = (await api('/listings/' + idParam)).listing; }
    catch (e) { if (id === viewId) setView(h('div', { class: 'formcard' }, h('p', null, e.status === 404 ? t('ad_not_found') : errMsg(e)), h('a', { class: 'btn', href: '#/' }, t('home')))); return; }
    if (id !== viewId) return;
    document.title = l.title + ' — RentHub';

    // المعرض
    const main = h('div', { class: 'main' });
    const thumbs = h('div', { class: 'thumbs' });
    const show = (i) => {
      main.textContent = '';
      const m = l.media[i];
      main.append(m.type === 'video' ? h('video', { src: m.url, controls: true, playsinline: true, preload: 'metadata' }) : h('img', { src: m.url, alt: l.title }));
      thumbs.querySelectorAll('.thumb').forEach((x, j) => x.classList.toggle('on', i === j));
    };
    if (l.media.length) {
      l.media.forEach((m, i) => thumbs.append(h('button', { class: 'thumb', type: 'button', onclick: () => show(i), 'aria-label': String(i + 1) },
        m.type === 'video' ? [h('video', { src: m.url + '#t=0.1', preload: 'metadata', muted: true }), h('span', { class: 'play' }, '▶')] : h('img', { src: m.url, alt: '', loading: 'lazy' }))));
      show(0);
    } else main.append(catById(l.category).icon);

    // الخصائص
    const attrEntries = Object.entries(l.attrs || {});
    const tv = (v) => (['auto', 'manual', 'yes', 'no', 'new', 'used', 'petrol', 'diesel', 'hybrid', 'electric'].includes(v) ? t(v) : v);

    // لوحة التواصل
    const side = h('div', { class: 'panel stack sticky' });
    add(side, 
      h('div', { class: 'dprice' }, money(l.price, l.currency), ' ', h('small', null, unitLabel(l.price_unit))),
      l.deposit ? h('div', { class: 'muted' }, `${t('deposit')}: ${money(l.deposit, l.currency)}`) : null,
      h('div', { class: 'owner' },
        h('div', { class: 'avatar' }, initial(l.owner.name)),
        h('div', null, h('a', { href: '#/user/' + l.owner.id }, h('b', null, l.owner.name)),
          h('div', { class: 'muted', style: { fontSize: '13px' } }, `${t('member_since')} ${new Date(l.owner.member_since).getFullYear()} · ${l.owner.listings_count} ${t('ads_count')}`))));
    if (l.is_owner) {
      add(side, 
        h('div', { class: 'notice' }, t('own_listing') + ' — ' + t('status_' + l.status)),
        h('a', { class: 'btn', href: '#/edit/' + l.id }, '✏️ ' + t('edit')),
        h('button', { class: 'btn btn-ghost', onclick: () => setStatus(l, l.status === 'rented' ? 'available' : 'rented') }, l.status === 'rented' ? t('mark_available') : t('mark_rented')),
        h('button', { class: 'btn btn-ghost', onclick: () => setStatus(l, l.status === 'hidden' ? 'available' : 'hidden') }, l.status === 'hidden' ? t('mark_available') : t('hide')),
        h('button', { class: 'btn btn-danger', onclick: () => delListing(l.id) }, '🗑 ' + t('delete')));
    } else if (me) {
      add(side, 
        h('button', { class: 'btn btn-lg', onclick: async (e) => {
          e.currentTarget.disabled = true;
          try { const r = await api('/conversations', { method: 'POST', body: { listing_id: l.id } }); location.hash = '#/chats/' + r.id; }
          catch (err) { toast(errMsg(err), 'err'); e.currentTarget.disabled = false; }
        } }, '💬 ' + t('chat_now')),
        l.phone ? h('div', { class: 'row' },
          h('a', { class: 'btn btn-ghost', style: { flex: 1 }, href: 'tel:' + l.phone.replace(/[^\d+]/g, '') }, '📞 ' + t('call'), ' ', h('span', { dir: 'ltr' }, l.phone)),
          h('a', { class: 'btn btn-ghost', style: { flex: 1 }, href: waLink(l.phone), target: '_blank', rel: 'noopener noreferrer' }, '🟢 ' + t('whatsapp'))) : null);
    } else {
      const next = encodeURIComponent('/listing/' + l.id);
      add(side, h('div', { class: 'notice' }, t('login_to_contact')),
        h('a', { class: 'btn', href: '#/login?next=' + next }, t('login')),
        h('a', { class: 'btn btn-ghost', href: '#/register?next=' + next }, t('register')));
    }
    const favB = h('button', { class: 'btn btn-ghost btn-sm', type: 'button' }, (l.is_fav ? '♥ ' : '♡ ') + t('favorites'));
    favB.addEventListener('click', async () => {
      if (!requireLogin()) return;
      try { const r = await api(`/listings/${l.id}/favorite`, { method: 'POST' }); l.is_fav = r.is_fav; favB.textContent = (r.is_fav ? '♥ ' : '♡ ') + t('favorites'); }
      catch (e) { toast(errMsg(e), 'err'); }
    });
    add(side, h('div', { class: 'row' }, favB,
      h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: async () => {
        const url = location.href;
        try { if (navigator.share) await navigator.share({ title: l.title, url }); else { await navigator.clipboard.writeText(url); toast(t('copied'), 'ok'); } } catch { /* cancelled */ }
      } }, '🔗 ' + t('share')),
      l.is_owner ? null : h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: async () => {
        if (!requireLogin()) return;
        const reason = prompt(t('report_reason'));
        if (!reason || reason.trim().length < 3) return;
        try { await api(`/listings/${l.id}/report`, { method: 'POST', body: { reason } }); toast(t('report_sent'), 'ok'); } catch (e) { toast(errMsg(e), 'err'); }
      } }, '🚩 ' + t('report'))));

    setView(h('div', { class: 'detail' },
      h('div', { class: 'stack' },
        h('div', { class: 'gallery' }, main, l.media.length > 1 ? thumbs : null),
        h('div', { class: 'panel' },
          h('h1', { class: 'dtitle' }, l.title),
          h('div', { class: 'chips' }, h('span', { class: 'chip' }, `${catById(l.category).icon} ${catName(l.category)}`), h('span', { class: 'chip gray' }, '📍 ' + l.city),
            h('span', { class: 'chip gray' }, timeAgo(l.created_at)), h('span', { class: 'chip gray' }, `👁 ${nf().format(l.views)} ${t('views')}`),
            l.status !== 'available' ? h('span', { class: 'chip', style: { background: '#fde68a' } }, t('status_' + l.status)) : null),
          attrEntries.length ? h('div', { class: 'attrs' }, attrEntries.map(([k, v]) => h('div', { class: 'attr' }, h('span', null, I18N[lang]['a_' + k] || k), h('b', null, tv(v))))) : null,
          h('h3', null, t('description')), h('div', { class: 'desc' }, l.description))),
      side));
  }
  async function setStatus(l, status) {
    try { await api(`/listings/${l.id}/status`, { method: 'PATCH', body: { status } }); toast(t('saved'), 'ok'); pageListing(l.id); }
    catch (e) { toast(errMsg(e), 'err'); }
  }
  async function delListing(id) {
    if (!confirm(t('confirm_delete'))) return;
    try { await api('/listings/' + id, { method: 'DELETE' }); toast(t('deleted'), 'ok'); location.hash = '#/my'; }
    catch (e) { toast(errMsg(e), 'err'); }
  }

  // ============ رفع الملفات ============
  const EXT_TYPE = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime' };
  async function prepareFile(file) {
    let type = file.type || EXT_TYPE[(file.name.split('.').pop() || '').toLowerCase()] || '';
    let blob = file;
    // تصغير الصور الكبيرة (صور الموبايل) قبل الرفع
    if (type.startsWith('image/') && type !== 'image/gif' && file.size > 1.5 * 1024 * 1024) {
      try {
        const bmp = await createImageBitmap(file);
        const scale = Math.min(1, 1920 / Math.max(bmp.width, bmp.height));
        const c = document.createElement('canvas');
        c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
        c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
        const out = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.85));
        if (out && out.size < file.size) { blob = out; type = 'image/jpeg'; }
      } catch { /* استخدم الأصل */ }
    }
    return { blob, type };
  }
  function uploadBlob(blob, type, onProgress) {
    return new Promise((resolve, reject) => {
      const x = new XMLHttpRequest();
      x.open('POST', '/api/upload');
      x.setRequestHeader('Authorization', 'Bearer ' + token);
      x.setRequestHeader('Content-Type', type);
      x.upload.onprogress = (e) => e.lengthComputable && onProgress && onProgress(e.loaded / e.total);
      x.onload = () => {
        let j = {}; try { j = JSON.parse(x.responseText); } catch { /* ignore */ }
        if (x.status < 300) resolve(j); else reject(new ApiError(j.error || 'server_error', j.message, x.status));
      };
      x.onerror = () => reject(new ApiError('network'));
      x.send(blob);
    });
  }

  // ============ نموذج إضافة / تعديل إعلان ============
  const OPT = {
    transmission: ['auto', 'manual'], fuel: ['petrol', 'diesel', 'hybrid', 'electric'], yn: ['yes', 'no'], cond: ['new', 'used'],
  };
  const ATTRS = {
    cars: [['brand', 'text'], ['model', 'text'], ['year', 'number'], ['transmission', 'sel', OPT.transmission], ['fuel', 'sel', OPT.fuel], ['driver', 'sel', OPT.yn]],
    apartments: [['bedrooms', 'number'], ['bathrooms', 'number'], ['area', 'number'], ['furnished', 'sel', OPT.yn]],
    houses: [['bedrooms', 'number'], ['bathrooms', 'number'], ['area', 'number'], ['furnished', 'sel', OPT.yn]],
    bikes: [['brand', 'text'], ['type', 'text'], ['condition', 'sel', OPT.cond]],
    equipment: [['brand', 'text'], ['model', 'text'], ['year', 'number'], ['capacity', 'text'], ['driver', 'sel', OPT.yn]],
    fashion: [['size', 'text'], ['condition', 'sel', OPT.cond]],
    boats: [['brand', 'text'], ['year', 'number'], ['capacity', 'text'], ['driver', 'sel', OPT.yn]],
  };
  const DEFAULT_ATTRS = [['brand', 'text'], ['condition', 'sel', OPT.cond]];

  async function pageForm(editId) {
    if (!me) { requireLogin(); return; }
    const id = ++viewId;
    let l = null;
    if (editId) {
      setView(spinner());
      try { l = (await api('/listings/' + editId)).listing; } catch (e) { toast(errMsg(e), 'err'); location.hash = '#/my'; return; }
      if (id !== viewId) return;
      if (!l.is_owner) { location.hash = '#/listing/' + editId; return; }
    }
    const state = { attrs: { ...(l?.attrs || {}) }, media: (l?.media || []).map((m) => ({ ...m, preview: m.url, done: true })) };
    const f = {
      category: select(catOptions(false), l?.category || 'cars'),
      title: h('input', { value: l?.title || '', maxlength: 120, required: true }),
      description: h('textarea', { maxlength: 5000, required: true }),
      price: h('input', { type: 'number', min: 0, step: 'any', value: l ? l.price : '', required: true }),
      price_unit: select(unitOptions(false), l?.price_unit || 'day'),
      currency: select(meta.currencies.map((c) => [c, c]), l?.currency || 'JOD'),
      deposit: h('input', { type: 'number', min: 0, step: 'any', value: l?.deposit ?? '' }),
      city: h('input', { value: l?.city || me.city || '', required: true, maxlength: 60 }),
      phone: h('input', { type: 'tel', value: l?.phone || '', placeholder: t('phone_hint'), dir: 'ltr' }),
    };
    f.description.value = l?.description || '';
    const attrBox = h('div', { class: 'form2 full', style: { gridColumn: '1/-1' } });
    function renderAttrs() {
      attrBox.textContent = '';
      for (const [key, kind, opts] of ATTRS[f.category.value] || DEFAULT_ATTRS) {
        const label = t('a_' + key);
        let input;
        if (kind === 'sel') input = select([['', '—'], ...opts.map((o) => [o, t(o)])], state.attrs[key] || '');
        else input = h('input', { type: kind, value: state.attrs[key] || '', maxlength: 100 });
        input.addEventListener('change', () => { state.attrs[key] = input.value.trim(); });
        input.addEventListener('input', () => { state.attrs[key] = input.value.trim(); });
        attrBox.append(field(label, input));
      }
    }
    f.category.addEventListener('change', () => { state.attrs = {}; renderAttrs(); });
    renderAttrs();

    // الوسائط
    const grid = h('div', { class: 'mediagrid' });
    const fileInput = h('input', { type: 'file', accept: 'image/*,video/mp4,video/webm,video/quicktime', multiple: true, hidden: true });
    const err = h('div', { class: 'err', role: 'alert' });
    const submit = h('button', { class: 'btn btn-lg', type: 'submit' }, l ? t('save') : t('publish'));
    const refreshSubmit = () => { submit.disabled = state.media.some((m) => !m.done); };
    function renderMedia() {
      grid.textContent = '';
      const firstImg = state.media.findIndex((m) => m.type === 'image');
      state.media.forEach((m, i) => {
        const prog = h('i');
        prog.style.width = (m.progress || (m.done ? 100 : 0)) + '%';
        m.progEl = prog;
        const item = h('div', { class: 'mitem' + (i === firstImg ? ' first' : ''), title: i === firstImg ? t('cover') : '' },
          m.type === 'video' ? h('video', { src: m.preview, muted: true, preload: 'metadata' }) : h('img', { src: m.preview, alt: '' }),
          i === firstImg ? h('span', { class: 'lab' }, t('cover')) : null,
          m.done ? null : h('div', { class: 'prog' }, prog),
          h('button', { class: 'x', type: 'button', 'aria-label': t('remove'), onclick: (e) => { e.stopPropagation(); state.media.splice(i, 1); renderMedia(); refreshSubmit(); } }, '✕'));
        if (m.type === 'image' && i !== firstImg) item.addEventListener('click', () => { state.media.splice(i, 1); state.media.unshift(m); renderMedia(); });
        grid.append(item);
      });
    }
    fileInput.addEventListener('change', async () => {
      err.textContent = '';
      const files = [...fileInput.files]; fileInput.value = '';
      for (const file of files) {
        if (state.media.length >= MAX_MEDIA) { err.textContent = t('files_hint'); break; }
        const { blob, type } = await prepareFile(file);
        if (!type) { err.textContent = t('err_bad_file'); continue; }
        const item = { type: type.startsWith('video/') ? 'video' : 'image', preview: URL.createObjectURL(blob), done: false, progress: 0 };
        state.media.push(item); renderMedia(); refreshSubmit();
        uploadBlob(blob, type, (p) => { item.progress = Math.round(p * 100); if (item.progEl) item.progEl.style.width = item.progress + '%'; })
          .then((r) => { item.url = r.url; item.done = true; renderMedia(); refreshSubmit(); })
          .catch((e) => { state.media.splice(state.media.indexOf(item), 1); err.textContent = errMsg(e); renderMedia(); refreshSubmit(); });
      }
    });
    renderMedia();

    const form = h('form', { class: 'panel formwide', novalidate: true, onsubmit: async (e) => {
      e.preventDefault(); err.textContent = '';
      const body = {
        category: f.category.value, title: f.title.value, description: f.description.value, price: f.price.value,
        price_unit: f.price_unit.value, currency: f.currency.value, deposit: f.deposit.value || null, city: f.city.value, phone: f.phone.value || null,
        attrs: Object.fromEntries(Object.entries(state.attrs).filter(([k, v]) => v && (ATTRS[f.category.value] || DEFAULT_ATTRS).some((a) => a[0] === k))),
        media: state.media.filter((m) => m.done).map((m) => m.url), status: l?.status,
      };
      if (!body.title.trim() || !body.description.trim() || body.price === '' || !body.city.trim()) { err.textContent = t('err_validation'); return; }
      submit.disabled = true;
      try {
        const r = l ? await api('/listings/' + l.id, { method: 'PUT', body }) : await api('/listings', { method: 'POST', body });
        toast(t('saved'), 'ok');
        location.hash = '#/listing/' + (l ? l.id : r.id);
      } catch (ex) { err.textContent = errMsg(ex); submit.disabled = false; }
    } },
      h('h1', null, l ? t('edit_ad') : t('new_ad')),
      h('div', { class: 'form2' },
        field(t('category'), f.category), field(t('title'), f.title),
        h('div', { class: 'full field' }, h('label', null, t('desc')), f.description),
        field(t('price'), f.price), field(t('unit'), f.price_unit), field(t('currency'), f.currency), field(t('deposit_opt'), f.deposit),
        field(t('city'), f.city), field(t('phone'), f.phone),
        attrBox,
        h('div', { class: 'full' }, h('label', { class: 'muted', style: { fontWeight: 600, fontSize: '13px' } }, t('photos_videos')),
          h('div', { class: 'drop', onclick: () => fileInput.click() }, '📷 ' + t('add_files'), h('div', { style: { fontSize: '12px', marginTop: '4px' } }, t('files_hint'))),
          fileInput, grid)),
      err, h('div', { class: 'row' }, submit, h('a', { class: 'btn btn-ghost', href: l ? '#/listing/' + l.id : '#/' }, t('cancel'))));
    setView(form);
  }

  // ============ تسجيل الدخول والتسجيل ============
  function pageAuth(mode, query) {
    if (me) { location.hash = '#/'; return; }
    const reg = mode === 'register';
    const f = {
      name: h('input', { autocomplete: 'name', required: true, maxlength: 60 }),
      email: h('input', { type: 'email', autocomplete: 'email', required: true, dir: 'ltr' }),
      phone: h('input', { type: 'tel', autocomplete: 'tel', required: true, dir: 'ltr', placeholder: '07XXXXXXXX' }),
      password: h('input', { type: 'password', autocomplete: reg ? 'new-password' : 'current-password', required: true, minlength: reg ? 8 : 1 }),
    };
    const err = h('div', { class: 'err', role: 'alert' });
    const btn = h('button', { class: 'btn btn-lg btn-block', type: 'submit' }, reg ? t('register') : t('login'));
    const form = h('form', { class: 'formcard stack', onsubmit: async (e) => {
      e.preventDefault(); err.textContent = ''; btn.disabled = true;
      try {
        const body = reg ? { name: f.name.value, email: f.email.value, phone: f.phone.value, password: f.password.value } : { email: f.email.value, password: f.password.value };
        const r = await api(reg ? '/register' : '/login', { method: 'POST', body });
        setSession(r.token, r.user);
        toast(`${t('welcome')} ${r.user.name}`, 'ok');
        const next = query.next ? decodeURIComponent(query.next) : '/';
        location.hash = '#' + (next.startsWith('/') ? next : '/');
      } catch (ex) { err.textContent = errMsg(ex); btn.disabled = false; }
    } },
      h('h1', null, reg ? t('register_title') : t('login_title')),
      reg ? field(t('name'), f.name) : null, field(t('email'), f.email), reg ? field(t('phone'), f.phone) : null,
      field(t('password') + (reg ? ` (${t('password_hint')})` : ''), f.password), err, btn,
      h('p', { class: 'muted', style: { textAlign: 'center', margin: 0 } }, reg ? t('have_account') : t('no_account'), ' ',
        h('a', { href: (reg ? '#/login' : '#/register') + (query.next ? '?next=' + query.next : '') }, reg ? t('login') : t('register'))));
    setView(form);
  }

  // ============ الدردشة ============
  async function pageChats(convId) {
    if (!me) { requireLogin(); return; }
    const id = ++viewId;
    const wrap = h('div', { class: 'chat' + (convId ? ' has-thread' : '') });
    const listEl = h('div', { class: 'clist' });
    const threadEl = h('div', { class: 'thread' });
    wrap.append(listEl, threadEl);
    setView(wrap);

    async function refreshList() {
      try {
        const r = await api('/conversations');
        if (id !== viewId) return;
        listEl.textContent = '';
        if (!r.items.length) listEl.append(h('div', { class: 'empty' }, t('no_chats')));
        r.items.forEach((c) => {
          const last = c.last_body || (c.last_media ? (c.last_media === 'video' ? t('video') : t('photo')) : '');
          listEl.append(h('a', { class: 'citem' + (String(c.id) === String(convId) ? ' on' : ''), href: '#/chats/' + c.id },
            h('div', { class: 'thumbimg' }, c.cover ? h('img', { src: c.cover, alt: '', style: { width: '100%', height: '100%', objectFit: 'cover' } }) : '📦'),
            h('div', { class: 'info' }, h('b', null, c.other_name), h('span', null, c.title), h('span', null, last)),
            c.unread && String(c.id) !== String(convId) ? h('span', { class: 'unread' }, c.unread) : null));
        });
        if (!convId) { unread = r.items.reduce((s, c) => s + c.unread, 0); renderBadges(); }
      } catch (e) { listEl.textContent = errMsg(e); }
    }

    if (!convId) {
      chatCtx = { id: null, refreshList, append() {}, markRead() {} };
      threadEl.append(h('div', { class: 'empty' }, t('pick_chat')));
      refreshList();
      return;
    }

    const msgsEl = h('div', { class: 'msgs' });
    const seen = new Set();
    let lastId = 0;
    const renderMsg = (m) => {
      if (seen.has(m.id)) return; seen.add(m.id); lastId = Math.max(lastId, m.id);
      const mine = m.sender_id === me.id;
      const media = m.media_url ? (m.media_type === 'video' ? h('video', { src: m.media_url, controls: true, preload: 'metadata', playsinline: true }) : h('a', { href: m.media_url, target: '_blank', rel: 'noopener' }, h('img', { src: m.media_url, alt: '', loading: 'lazy' }))) : null;
      const nearBottom = msgsEl.scrollHeight - msgsEl.scrollTop - msgsEl.clientHeight < 140;
      msgsEl.append(h('div', { class: 'msg' + (mine ? ' me' : '') }, media, m.body ? h('div', null, m.body) : null, h('time', null, clock(m.created_at))));
      if (nearBottom || mine) msgsEl.scrollTop = msgsEl.scrollHeight;
    };
    const markRead = async () => { try { await api(`/conversations/${convId}/messages?after=${lastId}`); refreshUnread(); } catch { /* ignore */ } };
    chatCtx = { id: Number(convId), refreshList, append: renderMsg, markRead };

    let data;
    try { data = await api(`/conversations/${convId}/messages`); } catch (e) { threadEl.append(h('div', { class: 'empty' }, errMsg(e))); refreshList(); return; }
    if (id !== viewId) return;
    const ta = h('textarea', { rows: 1, placeholder: t('type_msg'), maxlength: 2000, 'aria-label': t('type_msg') });
    const fileIn = h('input', { type: 'file', accept: 'image/*,video/mp4,video/webm,video/quicktime', hidden: true });
    const sendBtn = h('button', { class: 'btn', type: 'submit' }, t('send'));
    async function send(mediaUrl) {
      const body = ta.value.trim();
      if (!body && !mediaUrl) return;
      sendBtn.disabled = true;
      try {
        const r = await api(`/conversations/${convId}/messages`, { method: 'POST', body: { body, media_url: mediaUrl || undefined } });
        ta.value = ''; ta.style.height = 'auto'; renderMsg(r.message); refreshList();
      } catch (e) { toast(errMsg(e), 'err'); }
      sendBtn.disabled = false; ta.focus();
    }
    fileIn.addEventListener('change', async () => {
      const file = fileIn.files[0]; fileIn.value = '';
      if (!file) return;
      const { blob, type } = await prepareFile(file);
      if (!type) { toast(t('err_bad_file'), 'err'); return; }
      toast(t('uploading'));
      try { const r = await uploadBlob(blob, type); await send(r.url); } catch (e) { toast(errMsg(e), 'err'); }
    });
    ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); } });
    ta.addEventListener('input', () => { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, 120) + 'px'; });
    const lst = data.conversation.listing;
    threadEl.append(
      h('div', { class: 'thead' },
        h('a', { class: 'iconbtn back', href: '#/chats', 'aria-label': t('back') }, lang === 'ar' ? '→' : '←'),
        h('div', { class: 'avatar', style: { width: '40px', height: '40px', fontSize: '16px' } }, initial(data.conversation.other.name)),
        h('div', { style: { minWidth: 0 } }, h('b', null, data.conversation.other.name), h('div', null, h('a', { href: '#/listing/' + lst.id, style: { fontSize: '13px' } }, lst.title)))),
      msgsEl,
      h('form', { class: 'composer', onsubmit: (e) => { e.preventDefault(); send(); } },
        h('button', { class: 'iconbtn', type: 'button', 'aria-label': t('add_files'), onclick: () => fileIn.click() }, '📎'), fileIn, ta, sendBtn));
    data.items.forEach(renderMsg);
    msgsEl.scrollTop = msgsEl.scrollHeight;
    refreshList(); refreshUnread();
  }

  // ============ إعلاناتي / المفضلة / صفحة معلن ============
  async function pageMy() {
    if (!me) { requireLogin(); return; }
    const id = ++viewId; setView(spinner());
    try {
      const r = await api('/my/listings');
      if (id !== viewId) return;
      const view = h('div', null, h('h1', null, t('my_ads_title')));
      if (!r.items.length) view.append(h('p', { class: 'muted' }, t('no_my_ads')), h('a', { class: 'btn', href: '#/new' }, '➕ ' + t('add_ad')));
      else view.append(h('div', { class: 'grid' }, r.items.map((l) => listingCard(l, h('div', { class: 'mine-actions' },
        h('a', { class: 'btn btn-ghost btn-sm', href: '#/edit/' + l.id }, '✏️ ' + t('edit')),
        h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: async () => {
          try { await api(`/listings/${l.id}/status`, { method: 'PATCH', body: { status: l.status === 'rented' ? 'available' : 'rented' } }); pageMy(); } catch (e) { toast(errMsg(e), 'err'); }
        } }, l.status === 'rented' ? t('mark_available') : t('mark_rented')),
        h('button', { class: 'btn btn-danger btn-sm', type: 'button', onclick: async () => {
          if (!confirm(t('confirm_delete'))) return;
          try { await api('/listings/' + l.id, { method: 'DELETE' }); toast(t('deleted'), 'ok'); pageMy(); } catch (e) { toast(errMsg(e), 'err'); }
        } }, '🗑'))))));
      setView(view);
    } catch (e) { setView(h('p', null, errMsg(e))); }
  }
  async function pageFavs() {
    if (!me) { requireLogin(); return; }
    const id = ++viewId; setView(spinner());
    try {
      const r = await api('/favorites');
      if (id !== viewId) return;
      setView(h('div', null, h('h1', null, t('favs_title')), r.items.length ? cardsGrid(r.items) : h('p', { class: 'muted' }, t('no_favs'))));
    } catch (e) { setView(h('p', null, errMsg(e))); }
  }
  async function pageUser(uid) {
    const id = ++viewId; setView(spinner());
    try {
      const r = await api('/users/' + uid);
      if (id !== viewId) return;
      setView(h('div', null,
        h('div', { class: 'owner' }, h('div', { class: 'avatar' }, initial(r.user.name)),
          h('div', null, h('h1', { style: { margin: 0 } }, r.user.name), h('div', { class: 'muted' }, `${t('member_since')} ${new Date(r.user.created_at).getFullYear()}`, r.user.city ? ' · 📍 ' + r.user.city : ''))),
        r.user.bio ? h('p', { class: 'desc' }, r.user.bio) : null,
        h('h2', { class: 'sec' }, t('owner_ads')), r.listings.length ? cardsGrid(r.listings) : h('p', { class: 'muted' }, t('no_results'))));
    } catch (e) { setView(h('p', null, e.status === 404 ? t('not_found') : errMsg(e))); }
  }

  // ============ الحساب ============
  function pageProfile() {
    if (!me) { requireLogin(); return; }
    ++viewId;
    const f = {
      name: h('input', { value: me.name, required: true, maxlength: 60 }), phone: h('input', { type: 'tel', value: me.phone || '', dir: 'ltr' }),
      city: h('input', { value: me.city || '', maxlength: 60 }), bio: h('textarea', { maxlength: 500, style: { minHeight: '90px' } }),
      cur: h('input', { type: 'password', autocomplete: 'current-password' }), npw: h('input', { type: 'password', autocomplete: 'new-password', minlength: 8 }),
    };
    f.bio.value = me.bio || '';
    const err = h('div', { class: 'err', role: 'alert' });
    setView(h('div', { class: 'formcard stack', style: { maxWidth: '560px' } },
      h('div', { class: 'owner' }, h('div', { class: 'avatar' }, initial(me.name)), h('div', null, h('b', null, me.name), h('div', { class: 'muted', dir: 'ltr', style: { textAlign: 'start' } }, me.email))),
      h('div', { class: 'row' }, h('a', { class: 'btn btn-ghost btn-sm', href: '#/my' }, t('my_ads')), h('a', { class: 'btn btn-ghost btn-sm', href: '#/favorites' }, '❤ ' + t('favorites')), h('a', { class: 'btn btn-ghost btn-sm', href: '#/chats' }, '💬 ' + t('chats'))),
      h('form', { class: 'stack', onsubmit: async (e) => {
        e.preventDefault(); err.textContent = '';
        try {
          const body = { name: f.name.value, phone: f.phone.value, city: f.city.value || null, bio: f.bio.value || null };
          if (f.npw.value) { body.new_password = f.npw.value; body.current_password = f.cur.value; }
          const r = await api('/me', { method: 'PUT', body }); me = r.user; f.cur.value = f.npw.value = ''; renderChrome(); toast(t('saved'), 'ok');
        } catch (ex) { err.textContent = errMsg(ex); }
      } },
        h('h3', { style: { margin: '6px 0 0' } }, t('profile_title')),
        field(t('name'), f.name), field(t('phone'), f.phone), field(t('city'), f.city), field(t('bio'), f.bio),
        h('h3', { style: { margin: '6px 0 0' } }, t('change_pw')), field(t('current_pw'), f.cur), field(t('new_pw'), f.npw), err,
        h('button', { class: 'btn', type: 'submit' }, t('save'))),
      h('button', { class: 'btn btn-danger', type: 'button', onclick: () => { clearSession(); toast(t('logged_out')); location.hash = '#/'; } }, t('logout'))));
  }

  // ============ الموجّه (Router) ============
  async function route() {
    chatCtx = null;
    document.title = 'RentHub';
    const raw = location.hash.slice(1) || '/';
    const [p, search] = raw.split('?');
    const query = Object.fromEntries(new URLSearchParams(search || ''));
    const parts = p.split('/').filter(Boolean);
    markTab();
    const [a, b] = parts;
    if (!a) return pageHome();
    if (a === 'browse') return pageBrowse(query);
    if (a === 'listing' && b) return pageListing(b);
    if (a === 'new') return pageForm(null);
    if (a === 'edit' && b) return pageForm(b);
    if (a === 'login') return pageAuth('login', query);
    if (a === 'register') return pageAuth('register', query);
    if (a === 'chats') return pageChats(b);
    if (a === 'my') return pageMy();
    if (a === 'favorites') return pageFavs();
    if (a === 'user' && b) return pageUser(b);
    if (a === 'profile') return pageProfile();
    ++viewId;
    setView(h('div', { class: 'formcard' }, h('p', null, t('not_found')), h('a', { class: 'btn', href: '#/' }, t('home'))));
  }

  // ============ تشغيل ============
  $('#topsearch').addEventListener('submit', (e) => {
    e.preventDefault();
    location.hash = '#/browse?' + qs({ q: $('#topq').value.trim() });
  });
  $('#langBtn').addEventListener('click', () => {
    lang = lang === 'ar' ? 'en' : 'ar';
    localStorage.setItem('lang', lang);
    renderChrome(); route();
  });
  let deferredPrompt = null;
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferredPrompt = e; $('#installBtn').hidden = false; });
  $('#installBtn').addEventListener('click', async () => {
    if (!deferredPrompt) return;
    deferredPrompt.prompt(); await deferredPrompt.userChoice; deferredPrompt = null; $('#installBtn').hidden = true;
  });
  window.addEventListener('hashchange', route);
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});

  (async function boot() {
    try { meta = await api('/meta'); } catch { /* سيُعاد المحاولة عند أول طلب */ }
    if (token) {
      try { me = (await api('/me')).user; connectStream(); refreshUnread(); } catch { /* الجلسة منتهية */ }
    }
    renderChrome();
    route();
  })();
})();
