/* Roamkeep — main application script.
 * Loaded as a classic script after supabase.js.
 * All interactive behaviour is wired in init() via addEventListener,
 * so no inline handlers are required and strict CSP (script-src 'self')
 * works without 'unsafe-inline'. */
(() => {
  'use strict';

  // ── BACKEND CONFIG ─────────────────────────────────────────────
  // Roamkeep is multi-tenant by deployment: every family runs their OWN
  // Supabase project, and the app is pointed at one at first run rather
  // than being compiled against it. So there is deliberately no project
  // URL or anon key in this source file.
  //
  // Resolution order:
  //   1. Stored config (Capacitor Preferences on native, localStorage on
  //      the PWA) — written when a setup link / QR is accepted.
  //   2. BAKED_BACKEND, which build.js substitutes from a gitignored
  //      deploy.config.json. That lets a pre-connected PWA be published
  //      to a fixed URL, while the Play Store build ships with none.
  //   3. Nothing → the Connect screen.
  //
  // The anon key is public by design (RLS is the security boundary), but
  // keeping it out of the repo means the source-available release doesn't
  // hand out a pointer to one specific family's project.
  const BAKED_BACKEND = { url: '', anonKey: '' }; /* BUILD_INJECT_BACKEND */
  const BACKEND_STORE_KEY = 'rk_backend';
  // Landing page for setup links. Its only job is to say "install the app"
  // to someone who taps the link without it; the app itself claims the URL
  // via Android App Links. The config never reaches this host — it lives
  // in the fragment.
  const SETUP_LINK_BASE = 'https://get.roamkeep.app/s';

  // ── TERMS OF USE ───────────────────────────────────────────────
  //
  // The binding document is the one published at get.roamkeep.app/terms,
  // and that is the ONLY copy. The gate screen summarises it and links to
  // it; it deliberately does not restate it. Two copies of a legal
  // document drift, and a contradiction between them is worse than either
  // alone — the same reasoning landing/terms and landing/privacy already
  // carry in their own headers.
  //
  // Bump TERMS_VERSION when the published terms change MATERIALLY. Every
  // member is then asked again on next open, which is what makes the
  // published "changes will be noted in the app's release notes" line
  // honest rather than a formality. Do not bump it for a typo.
  // 3 (4.11.1): leaving now deletes your account, and sharing stops while
  // notifications are off; both change what someone is agreeing to.
  const TERMS_VERSION = 3;
  const TERMS_DATE = '9 October 2026';        // landing/terms' date; cli/test.mjs checks
  // Tracked separately because the two documents move independently — v14
  // changed only the privacy policy, and showing one date for both on the
  // very screen asking people to agree again would be its own small lie.
  const PRIVACY_DATE = '19 November 2026';    // landing/privacy's date; cli/test.mjs checks
  const TERMS_URL = 'https://get.roamkeep.app/terms';
  const PRIVACY_URL = 'https://get.roamkeep.app/privacy';
  const TERMS_STORE_KEY = 'rk_terms';

  // The two status strings the app writes for itself. Constants because
  // they are now written in one place and read in another — disconnect
  // sets the marker, the next launch retracts it — and two copies of a
  // magic string are two things that can drift apart silently.
  // STATUS_DEFAULT matches the keep_members.status column default in
  // db/schema.sql, so a retracted marker looks exactly like a row that
  // never carried one.
  const STATUS_DEFAULT = '📍 Location sharing on';
  const STATUS_DISCONNECTED = '🔌 Disconnected this device';
  // 4.11.1: written by the native side when it stops sharing because the
  // tracking notification cannot be shown (LocationForegroundService
  // .STATUS_NOTIFICATIONS_OFF; keep the two identical).
  const STATUS_NOTIFICATIONS_OFF = '🔕 Not sharing: notifications are off';
  // 4.13.2: the same, when Roamkeep has no precise location
  // (LocationForegroundService.STATUS_LOCATION_OFF; keep the two identical).
  const STATUS_LOCATION_OFF = '🚫 Not sharing: location access is off';

  // Assigned once a backend is resolved; every consumer reads these.
  let SB_URL = '';
  let SB_KEY = '';
  // Avatar choices — one array feeds the create, join AND profile-edit
  // pickers. Faces grouped first (they fill the round chip cleanly); the
  // two full-body Australians (kangaroo, croc) sit last since no face
  // variant exists. Every entry is ≤ 8 code points (nm_avatar_len).
  const AVATARS = ['🧑', '👩', '👨', '👧', '👦', '🧓', '👴', '👵', '🧒', '🧔', '👱', '👩‍🦰', '👨‍🦰', '🧕',
    '🐶', '🐱', '🦊', '🐷', '🐮', '🐻', '🐼', '🐨', '🐻‍❄️', '🦁', '🐯', '🐰', '🐵', '🐸', '🐔', '🐧', '🦉', '🦄', '🐢', '🦘', '🐊'];
  const TILE_SIZE = 256;
  const DEFAULT_CENTRE = { lat: -33.87, lng: 151.21, zoom: 13 };
  // Zoom range. S.mZoom is fractional between these (pinch); the zoom
  // buttons step whole levels.
  const MIN_ZOOM = 2, MAX_ZOOM = 18;

  // ── SCHEMA COMPATIBILITY ───────────────────────────────────────
  //
  // Every family runs their own Supabase, and their database is upgraded
  // by their owner while every member's app updates on Google's schedule.
  // So there is always a window where a MIX of app versions is talking to
  // one database. Without a check, a build that needs something the
  // database lacks doesn't say so — it fails at whichever call site needs
  // the missing thing, and on the native path (SupabaseRest, no screen)
  // that failure is a Log.w and nothing else: alerts and trails just stop.
  //
  // NEEDS_SCHEMA is the minimum version THIS build requires. Raise it in
  // the same commit that starts using a new table, column or RPC.
  //
  // Deliberately NOT raised for v15's location_history.accuracy. Raising
  // it would refuse to start against every family database whose owner
  // has not run the migration, to gain a column nothing reads — spending
  // an outage on other people's servers to buy ourselves diagnostics.
  // The write sites gate on SCHEMA_WITH_ACCURACY below instead, so a
  // family still on 13 or 14 keeps working and simply records no
  // accuracy. This is the per-feature fallback the marker was designed
  // for; the hard gate stays reserved for things the app cannot run
  // without.
  const NEEDS_SCHEMA = 13;

  // The version at which location_history gained its accuracy column.
  const SCHEMA_WITH_ACCURACY = 15;

  // v16: get_invite() (owner-only code read) and prune_keep_history() (the
  // 7-day retention for the whole keep). Both fall back without it.
  const SCHEMA_WITH_GET_INVITE = 16;
  const SCHEMA_WITH_PRUNE = 16;

  // v17: sign-up control, account deletion, owner-issued password resets and
  // join approval. All four fall back to "Update your family server" (an
  // owner) or "ask an owner" (everyone else) — never an error.
  const SCHEMA_WITH_V17_ACCOUNTS = 17;

  // v18: leaving deletes you. Leave, an owner's Remove and a completed child
  // request all delete the sign-in too, so the screens say so. On 17 the
  // app says what that server does: Remove leaves the sign-in, and adults
  // leave through delete_my_account.
  const SCHEMA_WITH_LEAVE_DELETES = 18;
  // v19: an owner's Decline deletes the account made to ask, and changes the
  // join code, as Remove does.
  const SCHEMA_WITH_DECLINE_DELETES = 19;

  // What to assume when roamkeep_meta / roamkeep_schema_version() is
  // absent. Every database provisioned before v12 is at 11 (the last
  // migration before the marker existed), so absence is a KNOWN version,
  // not an error — and treating it as one is what lets this release ship
  // without locking anyone out.
  const SCHEMA_PRE_META = 11;

  // The version this build installs and updates TO: db/schema.sql's stamp,
  // which provision.js carries (cli/test.mjs checks the two agree). Not a
  // requirement — NEEDS_SCHEMA is that — but what Settings measures a
  // family's server against when it offers an owner the update.
  const SHIPPED_SCHEMA = 21;

  // 4.7.0 shipped this equal to SCHEMA_PRE_META, so the gate was INERT on
  // arrival — a gate that demanded its own migration would have locked
  // every member out until their owner acted, making the mechanism's
  // first act in the world an outage it caused. 4.8.0 is the first
  // release to raise it, and it can only do that safely because 4.7.0 is
  // already installed and will show the outdated screen rather than
  // failing at whichever call needs keep_notify_prefs.

  // ── STATE ──────────────────────────────────────────────────────
  const S = {
    sb: null,
    user: null,
    keepId: null,
    keepCode: '',
    keepName: '',
    myId: null,
    members: [],
    // v17: joins waiting for an owner. Never in `members`: until approved
    // they are not part of the family, and every list, pin and count reads
    // `members`.
    pending: [],
    checkins: [],
    sosActive: false,
    channel: null,
    selAv: AVATARS[0],
    mLat: DEFAULT_CENTRE.lat,
    mLng: DEFAULT_CENTRE.lng,
    mZoom: DEFAULT_CENTRE.zoom,
    tiles: {},
    pinching: false,           // true mid-pinch: suppresses tile fetches
    dragging: false,
    dragStart: null,
    viewStart: null,
    mapCtx: null,
    authHandled: false,
    deferredPrompt: null,
    places: [],
    insidePlaces: new Set(),   // place IDs the local user is currently inside
    heldPlaces: new Map(),     // of those, arrivals not yet announced: id → { t } (arrivalSteps)
    placePicker: null,         // { lat, lng } while picking icon/name for a new place
    placeIcon: '🏠',
    placeRadius: 100,
    profileEdit: null,         // { memberId } while the edit-profile sheet is open
    trail: [],                 // breadcrumb points {lat,lng,recorded_at} for trailMemberId
    trailMemberId: null,       // whose trail is currently shown (null = none)
    trailLabel: '24h',         // window label in the trail pill ('24h' or a timeline day)
    trailCheckins: null,       // the live 24h trail's arrived/left rows; null for one past trip
    trailStops: null,          // stopsFrom(trailCheckins): where tripsFrom cuts the trail
    trackingMode: 'auto',      // auto | live | balanced | saver
    tlMemberId: null,          // timeline: selected member (defaults to self)
    tlDayOffset: 0,            // timeline: 0 = today … HISTORY_DAYS-1
    tlTrips: [],               // timeline: current day's trips, kept for tap-to-draw
    // The database's own schema version, read once at connect. Kept even
    // when the check passes: this is what a future per-feature fallback
    // reads (`if (S.schemaVersion >= 13) … else …`) if we ever switch
    // from refusing to degrading.
    schemaVersion: null,
    placeNotifyFor: null,      // place id while the per-place notify sheet is open
    // Per-place notification mutes, as a Set of 'subjectMemberId|placeId'.
    // Exception rows only — presence means MUTED. See loadNotifyPrefs.
    notifyPrefs: new Set(),
    inviteAfterSetup: false    // just created a Keep: open Invite once the setup sheet closes
  };

  const PLACE_ICONS = ['🏠', '🏫', '🏢', '🛒', '🏋️', '🏥', '⛪', '🌳', '🍴', '📍'];

  // ── PLATFORM ───────────────────────────────────────────────────
  // Capacitor injects window.Capacitor when running inside the native
  // Android shell. The web build (S3/CloudFront PWA) leaves it undefined,
  // so every isNative() caller transparently falls back to web APIs.
  const isNative = () => !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());

  // ── BACKEND CONFIG STORE ───────────────────────────────────────
  // Capacitor Preferences (SharedPreferences) on native so the value
  // survives WebView storage eviction; localStorage on the PWA.
  async function loadBackendConfig() {
    let raw = null;
    try {
      const Prefs = window.Capacitor?.Plugins?.Preferences;
      if (Prefs) {
        const { value } = await Prefs.get({ key: BACKEND_STORE_KEY });
        raw = value;
      } else {
        raw = localStorage.getItem(BACKEND_STORE_KEY);
      }
    } catch (_) {}
    if (raw) {
      try {
        const c = JSON.parse(raw);
        if (c && c.url && c.anonKey) return { url: c.url, anonKey: c.anonKey, code: c.code || null, fresh: !!c.fresh };
      } catch (_) { /* corrupt — fall through to the baked default */ }
    }
    if (BAKED_BACKEND.url && BAKED_BACKEND.anonKey) {
      return { url: BAKED_BACKEND.url, anonKey: BAKED_BACKEND.anonKey };
    }
    return null;
  }

  // `code` is the join code of the invite this device was connected with,
  // if it was. It is kept so the Join form can offer it again: after a
  // reload, an owner's removal or a declined request, the invite used to be
  // gone, and the Keep screen fell back to Create. It is what the invite
  // link itself carries, kept only on the device that received it.
  //
  // `fresh` marks a server this phone has just built and nobody has an
  // account on yet. It lasts from the end of phone setup to the first
  // sign-in, so an app closed in between reopens on setup's last screen
  // rather than on a bare Sign In tab (pvReopenReady).
  async function saveBackendConfig(cfg) {
    const raw = JSON.stringify({ v: 1, url: cfg.url, anonKey: cfg.anonKey, code: cfg.code || undefined,
      fresh: cfg.fresh ? true : undefined });
    try {
      const Prefs = window.Capacitor?.Plugins?.Preferences;
      if (Prefs) await Prefs.set({ key: BACKEND_STORE_KEY, value: raw });
      else localStorage.setItem(BACKEND_STORE_KEY, raw);
    } catch (e) { console.warn('saveBackendConfig', e); }
  }

  // Which terms version this device has accepted, or 0.
  //
  // Stored per DEVICE, not per account, and alongside the backend config
  // rather than in the family's database. Acceptance is this person on
  // this phone agreeing — it is not data their family should hold, and
  // putting it in Supabase would have made it a schema change and a
  // synchronisation problem for something neither needs.
  //
  // Android backup is off (see allowBackup in the manifest), so a
  // reinstall asks again. That is the correct outcome, not a bug.
  async function loadTermsAccepted() {
    try {
      const Prefs = window.Capacitor?.Plugins?.Preferences;
      const raw = Prefs
        ? (await Prefs.get({ key: TERMS_STORE_KEY })).value
        : localStorage.getItem(TERMS_STORE_KEY);
      if (!raw) return 0;
      const v = JSON.parse(raw);
      return Number(v && v.version) || 0;
    } catch (_) { return 0; }
  }

  async function saveTermsAccepted() {
    const raw = JSON.stringify({
      version: TERMS_VERSION,
      // What they agreed to and when, so a support question about which
      // wording someone saw has an answer. Both documents, because the
      // acceptance covers both and they are dated separately.
      terms: TERMS_DATE,
      privacy: PRIVACY_DATE,
      at: new Date().toISOString()
    });
    try {
      const Prefs = window.Capacitor?.Plugins?.Preferences;
      if (Prefs) await Prefs.set({ key: TERMS_STORE_KEY, value: raw });
      else localStorage.setItem(TERMS_STORE_KEY, raw);
    } catch (e) { console.warn('saveTermsAccepted', e); }
  }

  async function clearBackendConfig() {
    try {
      const Prefs = window.Capacitor?.Plugins?.Preferences;
      if (Prefs) await Prefs.remove({ key: BACKEND_STORE_KEY });
      else localStorage.removeItem(BACKEND_STORE_KEY);
    } catch (e) { console.warn('clearBackendConfig', e); }
  }

  // Accepts the setup link produced by the provisioning wizard and the
  // in-app invite share. Everything rides in the URL FRAGMENT, never the
  // query string: fragments are not sent to the server, so the landing
  // page's access logs can never contain a family's project URL or key.
  //
  //   https://get.roamkeep.app/s#v=1&u=<b64url(url)>&k=<anonKey>&c=<code>
  //
  // Also accepts the custom scheme (com.roamkeep.app://s#...) and a bare
  // fragment pasted on its own.
  //
  // 4.11.1: checked properly, not just "starts with https". A version this
  // build does not know is refused rather than guessed at. The server must
  // be an https address with a host and no user-info, query or fragment
  // (a path is allowed, for a self-hosted server behind a proxy). The key
  // must be present, bounded, and NOT a key that bypasses row-level
  // security: a secret key or a service_role JWT pasted into a setup link
  // by mistake would hand every holder of it the whole database. The same
  // rules hold in cli/src/link.js and tools/setup-link.js; cli/test.mjs
  // runs all three.
  function parseSetupLink(text) {
    if (!text) return null;
    const s = String(text).trim();
    const hash = s.indexOf('#');
    const frag = hash >= 0 ? s.slice(hash + 1) : s;
    let p;
    try { p = new URLSearchParams(frag); } catch (_) { return null; }
    const v = p.get('v');
    if (v !== null && v !== '1') return null;
    const u = p.get('u');
    const k = (p.get('k') || '').trim();
    if (!u || !k || k.length > 4096 || privilegedKey(k)) return null;
    let url;
    try {
      // base64url → the project URL. Tolerate a plain URL too, so a
      // hand-written link is not a silent failure.
      url = /^https?:\/\//i.test(u) ? u : atob(u.replace(/-/g, '+').replace(/_/g, '/'));
    } catch (_) { return null; }
    let at;
    try { at = new URL(url); } catch (_) { return null; }
    if (at.protocol !== 'https:' || !at.hostname || at.username || at.password
        || at.search || at.hash) return null;
    const code = p.get('c');
    if (code !== null && !/^[A-Za-z0-9-]{1,64}$/.test(code)) return null;
    return { url: (at.origin + at.pathname).replace(/\/+$/, ''), anonKey: k, code: code || null };
  }

  // A key that bypasses row-level security: a Supabase secret key, or a
  // legacy JWT whose role is service_role. Never connected with, never
  // handed out.
  function privilegedKey(k) {
    if (/^sb_secret_/i.test(k)) return true;
    const parts = String(k).split('.');
    if (parts.length !== 3) return false;
    try {
      const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
      const claims = JSON.parse(atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4)));
      return !!claims && claims.role === 'service_role';
    } catch (_) { return false; }
  }

  // Inverse of parseSetupLink — used by the invite share sheet.
  function buildSetupLink(code) {
    const u = btoa(SB_URL).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const parts = ['v=1', 'u=' + u, 'k=' + encodeURIComponent(SB_KEY)];
    if (code) parts.push('c=' + encodeURIComponent(code));
    return SETUP_LINK_BASE + '#' + parts.join('&');
  }

  // ── DOM HELPERS ────────────────────────────────────────────────
  const $ = (id) => document.getElementById(id);

  function show(id) {
    document.querySelectorAll('.screen').forEach(s => s.classList.remove('on'));
    const screen = $(id);
    if (!screen) return;
    screen.classList.add('on');
    // 4.11.2: a form button busied by btnLoad is put back whenever its screen
    // is shown. Sign in, Create Account, Create Keep and Join only reset
    // their button on an error; on success they move to another screen and
    // left it disabled, reading "Please wait", for the rest of the session.
    // So after Sign out the Sign In button could not be pressed again
    // without killing the app, and after a cancelled join request (which
    // signs out) neither could Create Account.
    screen.querySelectorAll('button[data-idle]').forEach((b) => {
      b.disabled = false;
      b.textContent = b.dataset.idle;
      delete b.dataset.idle;
    });
  }

  function setMsg(t) {
    const e = $('load-msg');
    if (e) e.textContent = t;
  }

  function fatal(msg) {
    const e = $('err-msg');
    if (e) e.textContent = msg;
    show('s-err');
  }

  function setErr(id, msg) {
    const e = $(id);
    if (!e) return;
    e.textContent = msg || '';
    e.style.display = msg ? 'block' : 'none';
    // Reset any success styling from prior signups
    if (msg) {
      e.style.background = '';
      e.style.color = '';
      e.style.borderLeftColor = '';
    }
  }

  function btnLoad(id, on, lbl) {
    const b = $(id);
    if (!b) return;
    b.disabled = on;
    b.textContent = on ? '⏳ Please wait…' : lbl;
    // Remembered so show() can put it back (see there).
    if (on) b.dataset.idle = lbl; else delete b.dataset.idle;
  }

  function toast(msg, type) {
    const c = $('toasts');
    if (!c) return;
    const t = document.createElement('div');
    t.className = 'toast' + (type ? ' ' + type : '');
    t.textContent = msg;
    c.appendChild(t);
    setTimeout(() => {
      t.style.opacity = '0';
      t.style.transition = 'opacity .35s';
      setTimeout(() => t.remove(), 350);
    }, 4000);
  }

  function timeAgo(iso) {
    if (!iso) return '';
    const d = Math.floor((Date.now() - new Date(iso)) / 1000);
    if (d < 10) return 'Just now';
    if (d < 60) return d + 's ago';
    if (d < 3600) return Math.floor(d / 60) + 'm ago';
    if (d < 86400) return Math.floor(d / 3600) + 'h ago';
    return Math.floor(d / 86400) + 'd ago';
  }

  // Activity-feed timestamps. Relative while fresh (the first hour, when
  // "12m ago" is the most useful read), then an absolute clock time once
  // "Nh ago" stops helping you reconstruct *when* something happened —
  // which was the whole complaint with the old relative-only stamps.
  // Time/date go through the device locale so 12h/24h matches the phone.
  function formatActivityTime(iso) {
    if (!iso) return '';
    const then = new Date(iso);
    if (isNaN(then)) return '';
    const diffS = Math.floor((Date.now() - then) / 1000);
    if (diffS < 10) return 'Just now';
    if (diffS < 3600) return Math.max(1, Math.floor(diffS / 60)) + 'm ago';

    const time = then.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const startOfYesterday = new Date(startOfToday); startOfYesterday.setDate(startOfToday.getDate() - 1);

    if (then >= startOfToday) return 'Today ' + time;
    if (then >= startOfYesterday) return 'Yesterday ' + time;

    const sameYear = then.getFullYear() === now.getFullYear();
    const date = then.toLocaleDateString([], sameYear
      ? { day: 'numeric', month: 'short' }
      : { day: 'numeric', month: 'short', year: 'numeric' });
    return date + ' ' + time;
  }

  // Safe DOM builder — text values go through textContent, not innerHTML.
  // 'style' is applied via CSSOM (style.cssText) so a strict
  // style-src CSP without 'unsafe-inline' still works.
  function el(tag, attrs, children) {
    const n = document.createElement(tag);
    if (attrs) {
      for (const k in attrs) {
        const v = attrs[k];
        if (v == null || v === false) continue;
        if (k === 'class') n.className = v;
        else if (k === 'text') n.textContent = v;
        else if (k === 'html') n.innerHTML = v;
        else if (k === 'dataset') for (const dk in v) n.dataset[dk] = v[dk];
        else if (k === 'style') n.style.cssText = v;
        else n.setAttribute(k, v === true ? '' : v);
      }
    }
    if (children) {
      for (const c of [].concat(children)) {
        if (c == null || c === false) continue;
        n.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
      }
    }
    return n;
  }

  function clear(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  // ── LUCIDE ICONS ───────────────────────────────────────────────
  // Inline SVG paths vendored from lucide.dev (MIT). We keep them
  // as strings so there's no runtime fetch and no build step; the
  // wrapper below renders one at a given pixel size using
  // currentColor, so consumers tint via regular CSS color.
  const LUCIDE = {
    users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
    'map-pin': '<path d="M20 10c0 7-8 13-8 13s-8-6-8-13a8 8 0 0 1 16 0z"/><circle cx="12" cy="10" r="3"/>',
    'map-pin-plus': '<path d="M19.914 11.105A7.298 7.298 0 0 0 20 10a8 8 0 0 0-16 0c0 4.993 5.539 10.193 7.399 11.799a1 1 0 0 0 1.202 0 32 32 0 0 0 .824-.738"/><circle cx="12" cy="10" r="3"/><path d="M16 18h6"/><path d="M19 15v6"/>',
    plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
    activity: '<path d="M22 12h-4l-3 9L9 3l-3 9H2"/>',
    'alert-triangle': '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3z"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
    'zoom-in': '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.35-4.35"/><path d="M11 8v6"/><path d="M8 11h6"/>',
    'zoom-out': '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.35-4.35"/><path d="M8 11h6"/>',
    'locate-fixed': '<path d="M2 12h3"/><path d="M19 12h3"/><path d="M12 2v3"/><path d="M12 19v3"/><circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="3"/>',
    pencil: '<path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/>',
    'trash-2': '<path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="M10 11v6"/><path d="M14 11v6"/>',
    x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
    share: '<path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"/><polyline points="16 6 12 2 8 6"/><line x1="12" y1="2" x2="12" y2="15"/>',
    'log-out': '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/>',
    'settings': '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.6 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.6a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9c.2.61.75 1.03 1.4 1.03H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
    download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>',
    history: '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l4 2"/>',
    qr: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><path d="M14 14h3v3h-3z"/><path d="M21 14v3"/><path d="M14 21h3"/><path d="M21 21h.01"/>',
    save: '<path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/>',
    info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>'
  };

  function iconSvg(name, size) {
    const body = LUCIDE[name];
    if (!body) return '';
    const s = size || 20;
    return '<svg xmlns="http://www.w3.org/2000/svg" width="' + s + '" height="' + s +
           '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
           'stroke-linecap="round" stroke-linejoin="round">' + body + '</svg>';
  }

  // Walk every .ic[data-icon] in the DOM and fill it with its SVG.
  // Called once on boot plus after any dynamic markup (e.g. nav
  // rebuild). Safe to call repeatedly — no-ops if already filled.
  function renderStaticIcons(root) {
    const host = root || document;
    host.querySelectorAll('.ic[data-icon]').forEach(n => {
      if (n.firstElementChild && n.firstElementChild.tagName === 'svg') return;
      const name = n.dataset.icon;
      const sz = n.dataset.iconSize ? Number(n.dataset.iconSize) : undefined;
      n.innerHTML = iconSvg(name, sz);
    });
  }

  function mapRpcError(error) {
    const code = (error && (error.message || '')).toString();
    // Join oracle: the server collapses {bad format, not found, expired}
    // into one opaque 'invalid_code', so the copy stays deliberately vague.
    if (code.includes('too_many_attempts')) return 'Too many tries. Wait an hour and try again, or ask your family for a fresh code.';
    if (code.includes('invalid_code') || code.includes('keep_not_found')) return 'That code didn’t work. Codes expire and get refreshed, so ask your family for the current one.';
    if (code.includes('invalid_family_name')) return 'Please enter a family name.';
    if (code.includes('invalid_display_name')) return 'Please enter your display name.';
    if (code.includes('invalid_avatar')) return 'Please choose an avatar.';
    if (code.includes('not_authenticated')) return 'Please sign in again.';
    if (code.includes('not_owner')) return 'Only an owner can do that.';
    if (code.includes('not_authorized')) return 'You can only edit your own profile. Ask an owner.';
    if (code.includes('member_not_found')) return 'That member is no longer in the Keep.';
    if (code.includes('not_adult')) return 'Only an adult can do that.';
    if (code.includes('last_owner')) return 'A Keep needs at least one owner. Make someone else an owner first.';
    if (code.includes('owner_must_be_adult')) return 'An owner must be an adult. Remove their owner role first.';
    if (code.includes('child_cannot_pause')) return 'Children can’t pause their own location.';
    if (code.includes('cannot_remove_self')) return 'You can’t remove yourself here. Use ' + leaveLabel() + ' in Settings.';
    if (code.includes('child_cannot_be_owner')) return 'A child can’t be an owner. Mark them as an adult first.';
    if (code.includes('child_cannot_leave')) return 'Children can’t leave a Keep on their own. Ask an adult in your family.';
    if (code.includes('invalid_pause')) return 'Pick a pause length up to 24 hours.';
    if (code.includes('protected_column')) return 'That change has to go through the family controls.';
    if (code.includes('recent_reset')) return 'Your password was reset with a code in the last day, so this account can’t be deleted until a day has passed. If you didn’t reset it, talk to your family’s owners.';
    if (code.includes('child_cannot_delete')) return 'Children can’t delete their own account. Ask an owner to (Settings → ' + leaveLabel() + ').';
    if (code.includes('not_child')) return 'Only a child’s account can be deleted by an owner. An adult deletes their own.';
    if (code.includes('member_elsewhere')) return 'That account is in another Keep too, so it can’t be deleted from here.';
    if (code.includes('family_exists')) return 'This family server already has a family on it. Ask one of its owners for an invite, or tap Use a different family server to set up your own.';
    if (code.includes('already_member')) return 'This account is already in a Keep. Leave it first (Settings → ' + leaveLabel() + '), or sign up with a different email.';
    if (code.includes('too_many_places')) return 'This Keep already has the maximum of 90 places. Delete one before adding another.';
    if (code.includes('cannot_reset_owner')) return 'Owners can’t be given a reset code. An owner resets their password with the Supabase account that holds your family’s server (sign-in screen → Forgot password?).';
    if (code.includes('cannot_reset_self')) return 'Change your own password in Settings.';
    if (code.includes('member_pending')) return 'They haven’t been approved yet.';
    if (code.includes('not_pending')) return 'They’re already in the Keep.';
    return error?.message || 'Something went wrong.';
  }

  // ── ROLE / TYPE / PAUSE HELPERS ────────────────────────────────
  // Two orthogonal axes on a member: role (owner|member) is admin power;
  // member_type (adult|child) is life-stage / tracking policy. paused_until
  // is an adult's time-boxed self-pause (NULL = active).
  function myMember() { return S.members.find(m => m.id === S.myId) || null; }
  function isPausedRow(m) {
    return !!(m && m.paused_until && new Date(m.paused_until).getTime() > Date.now());
  }
  // Owner drives the family-management UI; default false when a row hasn't
  // loaded yet so admin buttons don't flash in before we know the role.
  function amOwner() { const me = myMember(); return !!me && me.role === 'owner'; }

  function pauseClock(iso) {
    try { return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); }
    catch (_) { return ''; }
  }

  // ── TABS / SCREEN SWITCHERS ────────────────────────────────────
  function authTab(t) {
    document.querySelectorAll('#s-auth .tab').forEach((b, i) => {
      b.classList.toggle('on', (t === 'in' && i === 0) || (t === 'up' && i === 1));
    });
    $('tp-in').classList.toggle('on', t === 'in');
    $('tp-up').classList.toggle('on', t === 'up');
    $('tp-reset')?.classList.toggle('on', t === 'reset');
    // Carry the email across: whoever forgot a password has usually just
    // typed their address into Sign In.
    if (t === 'reset' && $('rs-e') && !$('rs-e').value) $('rs-e').value = ($('si-e')?.value || '').trim();
    setErr('auth-err', '');
  }

  // One rule wherever a password is set (4.11.3): sign-up, Change password, a
  // reset code and owner recovery. At least 8 characters, as the server also
  // enforces once updated; not the email's name or the app's; and not one of
  // the 5,000 most common passwords (data/common-passwords.txt, from the UK
  // NCSC's list), which are the guesses an attacker makes first. No rules
  // about mixing character types: current guidance (NIST SP 800-63B-4) says
  // not to impose them. The list loads only here, from the app itself; if it
  // is missing, the other rules still hold. A null answer means acceptable.
  async function passwordProblem(pw, email) {
    if (pw.length < 8) return 'Use at least 8 characters.';
    const low = pw.toLowerCase();
    const name = String(email || '').split('@')[0].toLowerCase();
    if ((name.length >= 3 && low.includes(name)) || low.includes('roamkeep')) {
      return 'Don’t use your email or the app’s name in your password.';
    }
    try {
      const P = await loadBundle('pwcheck.js', 'RoamkeepPasswords');
      if (P.isCommon(pw)) {
        return 'That’s one of the most common passwords, and among the first anyone would guess. Choose another.';
      }
    } catch (e) { console.warn('pwcheck', e); }
    return null;
  }

  // Redeeming an owner's reset code, signed out (redeem_password_reset is
  // the one v17 function anon may call). Every failure but a short
  // password answers the same "invalid", so the message cannot say which.
  async function resetGo() {
    if (!(S.schemaVersion >= SCHEMA_WITH_V17_ACCOUNTS)) {
      setErr('auth-err', 'Your family’s server needs updating before reset codes work. Ask whoever set it up.');
      return;
    }
    const email = ($('rs-e')?.value || '').trim();
    const code = ($('rs-c')?.value || '').trim();
    const pass = $('rs-p')?.value || '';
    if (!email || !code) { setErr('auth-err', 'Enter your email and the reset code.'); return; }
    const weak = await passwordProblem(pass, email);
    if (weak) { setErr('auth-err', weak); return; }
    btnLoad('rs-btn', true, 'Set new password →');
    setErr('auth-err', '');
    const { data, error } = await S.sb.rpc('redeem_password_reset',
      { p_email: email, p_code: code, p_new_password: pass });
    const r = Array.isArray(data) ? data[0] : data;
    if (error || r !== 'ok') {
      btnLoad('rs-btn', false, 'Set new password →');
      setErr('auth-err', r === 'weak_password'
        ? 'Choose a new password of at least 8 characters.'
        : error ? 'Couldn’t reach your family’s server. Check your connection and try again.'
        : 'That didn’t work. Check your email and the code. Codes last 15 minutes and stop ' +
          'working after 5 wrong tries, so you may need a new one.');
      return;
    }
    $('rs-c').value = '';
    $('rs-p').value = '';
    // Our own redemption: the notice that a code was used (checkResetNotice)
    // is for a phone that DIDN'T just do it.
    S._resetRedeemedHere = true;
    toast('🔑 Password changed', 'ok');
    const { error: e2 } = await S.sb.auth.signInWithPassword({ email, password: pass });
    btnLoad('rs-btn', false, 'Set new password →');
    if (e2) { authTab('in'); $('si-e').value = email; setErr('auth-err', e2.message); }
  }

  function keepTab(t) {
    document.querySelectorAll('#s-keep .tab').forEach((b, i) => {
      b.classList.toggle('on', (t === 'cr' && i === 0) || (t === 'jo' && i === 1));
    });
    $('tp-cr').classList.toggle('on', t === 'cr');
    $('tp-jo').classList.toggle('on', t === 'jo');
    setErr('keep-err', '');
  }

  function sTab(id, btn) {
    document.querySelectorAll('.stab').forEach(t => t.classList.remove('on'));
    if (btn) btn.classList.add('on');
    // Keep the bottom nav in step with the drawer tab. Switching tabs inside
    // the open drawer goes through a .stab tap (this fn) without touching the
    // bnav, which left the two strips highlighting different tabs. mobNav()
    // also routes through here, so both entry points stay in sync.
    document.querySelectorAll('.bnav-btn').forEach(b => b.classList.remove('on'));
    document.querySelector('.bnav-btn[data-nav="' + id + '"]')?.classList.add('on');
    document.querySelectorAll('.sp').forEach(p => p.classList.remove('on'));
    $('sp-' + id)?.classList.add('on');
    // The timeline renders lazily — its queries only run when looked at.
    if (id === 'timeline') initTimeline();
  }

  function mobNav(id, btn) {
    const sb = $('sidebar');
    const wasActive = btn && btn.classList.contains('on') && sb.classList.contains('mob');
    if (wasActive) {
      closeDrawer();
      return;
    }
    document.querySelectorAll('.bnav-btn').forEach(b => b.classList.remove('on'));
    if (btn) btn.classList.add('on');
    sb.classList.add('mob');
    // Look up the matching sidebar tab by data-tab so that adding or
    // reordering bnav/stab buttons doesn't desync the two strips.
    const stab = document.querySelector('.stab[data-tab="' + id + '"]');
    if (stab) sTab(id, stab);
  }

  function closeDrawer() {
    $('sidebar').classList.remove('mob');
    document.querySelectorAll('.bnav-btn').forEach(b => b.classList.remove('on'));
  }

  // ── AUTH ───────────────────────────────────────────────────────
  async function signIn() {
    const email = $('si-e').value.trim();
    const pass = $('si-p').value;
    if (!email || !pass) { setErr('auth-err', 'Please enter email and password.'); return; }
    btnLoad('si-btn', true, 'Sign In →');
    setErr('auth-err', '');
    const { error } = await S.sb.auth.signInWithPassword({ email, password: pass });
    if (error) {
      setErr('auth-err', error.message);
      btnLoad('si-btn', false, 'Sign In →');
    }
  }

  async function signUp() {
    const email = $('su-e').value.trim();
    const pass = $('su-p').value;
    if (!email) { setErr('auth-err', 'Please enter an email.'); return; }
    const weak = await passwordProblem(pass, email);
    if (weak) { setErr('auth-err', weak); return; }
    btnLoad('su-btn', true, 'Create Account →');
    setErr('auth-err', '');
    const { data, error } = await S.sb.auth.signUp({ email, password: pass });
    if (error) {
      // A family that has finished onboarding can turn sign-ups off on their
      // own project, which is the strongest answer to "anyone with the setup
      // link can reach our sign-up screen". Supabase's own wording for that
      // is "Signups not allowed for this instance", which reads like a fault.
      // It isn't one — somebody closed a door on purpose — so say that, and
      // point at the person who can open it.
      // v17's own gate (a trigger on auth.users) has reached the client as
      // its exception text, "signups_closed", but not always: in the rc9
      // device test the same refusal arrived as Supabase's generic "Database
      // error saving new user". So ask the gate itself. roamkeep_meta is
      // readable signed out (the version check needs it), and the gate is the
      // only trigger on auth.users, so a closed door explains the failure.
      // The dashboard switch arrives as Supabase's own wording. Both are a
      // door closed on purpose.
      let closed = /signups_closed/i.test(error.message || '');
      if (!closed && S.schemaVersion >= SCHEMA_WITH_V17_ACCOUNTS) {
        const st = await loadSignups();
        closed = !!st && st.state === 'closed';
      }
      setErr('auth-err', closed
        ? 'This family isn’t accepting new accounts right now. Ask whoever set up your '
          + 'Keep to open them (Settings → New accounts), then try again.'
        : /signups? not allowed/i.test(error.message || '')
        ? 'This family server isn’t accepting new accounts right now. Ask '
          + 'whoever set up your Keep to turn sign-ups on while you join.'
        : error.message);
      btnLoad('su-btn', false, 'Create Account →');
      return;
    }
    if (data?.session) {
      S.user = data.user;
      showKeepScreen();
    } else {
      btnLoad('su-btn', false, 'Create Account →');
      const e = $('auth-err');
      if (e) {
        e.textContent = '📧 Check your email for a confirmation link, then sign in.';
        e.style.display = 'block';
        e.style.background = '#edf7f0';
        e.style.color = 'var(--moss)';
        e.style.borderLeftColor = 'var(--moss)';
      }
    }
  }

  async function signOut() {
    // The sign-out control sits in the header next to routine actions and is
    // easy to hit by mistake; confirm before tearing down the session.
    if (!confirm('Sign out of Roamkeep?\n\nYou can sign back in with your email and password.')) return;
    if (S.channel) S.sb.removeChannel(S.channel);
    if (S.myId) {
      // Clear the FCM token alongside the offline flag so the
      // notify-checkin edge function stops fanning out to a device
      // that's no longer logged in. (It would otherwise still receive
      // pushes addressed to the previous user until FCM rotated the
      // token — annoying, and a privacy leak.)
      try {
        await S.sb.from('keep_members')
          .update({ online: false })
          .eq('id', S.myId);
        // The token moved out of keep_members in v14 — that row is readable
        // across the whole keep, and a push token is nobody else's business.
        await S.sb.from('keep_member_push')
          .update({ fcm_token: null, updated_at: new Date().toISOString() })
          .eq('member_id', S.myId);
      } catch (_) {}
    }
    // Stop the OS from firing geofence transitions or location updates
    // into whatever the previous session's auth was — otherwise the
    // receivers could post against a stale member id.
    const NG = nativeGeo();
    if (NG) {
      try { await NG.clearAll(); } catch (_) {}
      try { await NG.stopLocationUpdates(); } catch (_) {}
    }
    S._nativeGeoReady = false;
    S._nativeLocReady = false;
    unsubscribeTrail();
    stopPendingPoll();
    Object.assign(S, {
      user: null, keepId: null, myId: null,
      members: [], pending: [], checkins: [], sosActive: false,
      channel: null,
      tlMemberId: null, tlDayOffset: 0, tlTrips: []
    });
    // scope 'local': sign out THIS device. supabase-js defaults to 'global',
    // which revokes every session the account holds — so signing out (or
    // disconnecting an old phone after moving to a new one) logged the
    // person's OTHER devices out too, and their native tracking stopped
    // within the hour with no screen to say why.
    const offline = !(await signOutHere());
    if (offline) {
      // No SIGNED_OUT event comes from a sign-out the server never heard,
      // and supabase-js still holds the session in memory. A reload starts
      // clean from the storage signOutHere has just emptied.
      location.reload();
    }
  }

  // 4.11.1: sign out on THIS device, and make sure the session is gone from
  // it whether or not the server heard. supabase-js returns early, before
  // clearing anything, when its logout request fails on the network, and it
  // resolves rather than throws, so "Sign out" and "Disconnect" made offline
  // left a working session in storage that the next start picked up again.
  // Its keys are removed here directly, after it has had its chance.
  // @returns true if the server confirmed the sign-out.
  async function signOutHere() {
    let res = null;
    try { res = S.sb ? await S.sb.auth.signOut({ scope: 'local' }) : null; }
    catch (e) { res = { error: e }; }
    let key = null;
    try { key = S.sb && S.sb.auth && S.sb.auth.storageKey; } catch (_) {}
    if (!key && SB_URL) {
      const ref = /^https:\/\/([^./]+)\./.exec(SB_URL);
      if (ref) key = 'sb-' + ref[1] + '-auth-token';
    }
    if (key) {
      const store = buildAuthStorage();
      for (const k of [key, key + '-code-verifier', key + '-user']) {
        try { await store.removeItem(k); } catch (_) {}
        try { window.localStorage && window.localStorage.removeItem(k); } catch (_) {}
      }
    }
    if (res && res.error) {
      console.warn('sign-out not confirmed by the server; this device is signed out anyway', res.error);
      return false;
    }
    return true;
  }

  // ── AVATAR PICKER ──────────────────────────────────────────────
  function initAvPickers() {
    for (const id of ['cr-avs', 'jo-avs']) {
      const host = $(id);
      if (!host) continue;
      clear(host);
      AVATARS.forEach((a, i) => {
        host.appendChild(el('div', {
          class: 'av' + (i === 0 ? ' on' : ''),
          dataset: { action: 'pick-avatar', avatar: a },
          text: a
        }));
      });
    }
  }

  function pickAv(node, av) {
    node.closest('.av-row')?.querySelectorAll('.av').forEach(e => e.classList.remove('on'));
    node.classList.add('on');
    S.selAv = av;
  }

  // ── KEEP (via SECURITY DEFINER RPCs) ───────────────────────────
  async function createKeep() {
    const name = $('cr-name').value.trim();
    const fam = $('cr-fam').value.trim();
    if (!name) { setErr('keep-err', 'Please enter your display name.'); return; }
    if (!fam) { setErr('keep-err', 'Please enter a family name.'); return; }
    btnLoad('cr-btn', true, '🏰 Create Our Keep');
    setErr('keep-err', '');
    try {
      const { data, error } = await S.sb.rpc('create_keep', {
        p_family_name: fam,
        p_display_name: name,
        p_avatar: S.selAv
      });
      if (error) throw error;
      const row = Array.isArray(data) ? data[0] : data;
      if (!row) throw new Error('create_failed');
      S.keepId = row.keep_id;
      S.keepCode = row.keep_code;
      S.keepName = row.keep_name;
      S.myId = row.member_id;
      // v17: a new family starts with approval on, so an invite that gets
      // forwarded is a request to an owner, not a way in. create_keep leaves
      // it off for the sake of older apps, which have no approval screen.
      if (S.schemaVersion >= SCHEMA_WITH_V17_ACCOUNTS) {
        const { error: apErr } = await S.sb.rpc('set_require_approval', { p_keep_id: row.keep_id, p_on: true });
        if (apErr) {
          console.warn('set_require_approval', apErr);
          toast('Couldn’t turn on approval for new members. You can turn it on in Settings.', 'err');
        }
      }
      await launchApp();
      toast('🏰 Keep created!', 'ok');
      // A new family's next step is the rest of the family. One sheet at a
      // time: once launch has settled, after the permission sheet if it
      // opened one, else straight away.
      await launchSettled();
      if ($('setup-sheet')?.classList.contains('open')) S.inviteAfterSetup = true;
      else openInvite();
    } catch (e) {
      setErr('keep-err', mapRpcError(e));
      btnLoad('cr-btn', false, '🏰 Create Our Keep');
    }
  }

  async function joinKeep() {
    const name = $('jo-name').value.trim();
    const code = $('jo-code').value.trim().toUpperCase();
    if (!name) { setErr('keep-err', 'Please enter your display name.'); return; }
    // Accept both the new 12-char codes and any legacy short code still in
    // its grace window — the server is the authority on validity.
    if (code.length < 6 || code.length > 16) { setErr('keep-err', 'Please enter your family code.'); return; }
    btnLoad('jo-btn', true, '🏰 Join the Keep');
    setErr('keep-err', '');
    try {
      const { data, error } = await S.sb.rpc('join_keep_by_code', {
        p_code: code,
        p_display_name: name,
        p_avatar: S.selAv
      });
      if (error) throw error;
      const row = Array.isArray(data) ? data[0] : data;
      // v17: in, but waiting for an owner. Nothing may start yet.
      if (row && row.status === 'pending') {
        btnLoad('jo-btn', false, '🏰 Join the Keep');
        await showPending(row);
        return;
      }
      // join_keep_by_code returns a status instead of raising for the
      // invalid_code / too_many_attempts cases (so the rate-limit log
      // survives). Anything else but 'ok' is a failure: map it to friendly copy.
      if (!row || row.status !== 'ok') throw new Error(row?.status || 'join_failed');
      S.keepId = row.keep_id;
      S.keepCode = row.keep_code;
      S.keepName = row.keep_name;
      S.myId = row.member_id;
      await launchApp();
      toast('🏰 Joined ' + row.keep_name + '!', 'ok');
    } catch (e) {
      setErr('keep-err', mapRpcError(e));
      btnLoad('jo-btn', false, '🏰 Join the Keep');
    }
  }

  // ── NATIVE GEOFENCE (Android) ──────────────────────────────────
  // The native plugin registers geofences with Google Play Services,
  // whose BroadcastReceiver fires ENTER/EXIT even when our process is
  // dead. This is the only path that's actually reliable on Android
  // — the WebView JS engine is paused in the background regardless of
  // battery settings, so the JS-side checkGeofenceTransitions() can't
  // see transitions until the user reopens the app.
  //
  // All four helpers are no-ops on web and iOS (plugin is Android-only).
  function nativeGeo() {
    return window.Capacitor?.Plugins?.NativeGeofence || null;
  }

  // Stop every native watcher and forget the stored context, places and
  // queue. For a device that no longer belongs to the membership it was
  // tracking for. Harmless where nothing was armed.
  async function teardownNative() {
    const NG = nativeGeo();
    if (NG) {
      try { await NG.clearAll(); } catch (_) {}
      try { await NG.stopLocationUpdates(); } catch (_) {}
    }
    S._nativeGeoReady = false;
    S._nativeLocReady = false;
  }

  // Pushes Supabase context (URL, keys, tokens, member identity) into
  // SharedPreferences so the native receiver can POST check-ins on its
  // own, then seeds the current places list into GeofencingClient.
  // Called from launchApp() once we know user + keep + members.
  // Single-flight + short debounce. launchApp arms once, then a resume or
  // a pause-reconcile can ask again moments later; each full run writes
  // "app: opened + initialized" and "geo: armed N fence(s)" to the black
  // box, so repeats buried the journal.
  //
  // Only a run that actually ARMS updates the timestamp — the paused and
  // unavailable early-returns must not suppress a later real arm (that
  // would leave tracking down after a pause ends).
  let _initGeoInFlight = null;
  let _initGeoArmedMs = 0;
  const INIT_GEO_MIN_GAP_MS = 8000;

  async function initNativeGeofence() {
    if (_initGeoInFlight) return _initGeoInFlight;
    const since = Date.now() - _initGeoArmedMs;
    if (_initGeoArmedMs && since < INIT_GEO_MIN_GAP_MS) {
      console.info('skip initNativeGeofence: armed ' + Math.round(since / 1000) + 's ago');
      return;
    }
    _initGeoInFlight = (async () => {
      const armed = await _initNativeGeofenceImpl();
      if (armed) _initGeoArmedMs = Date.now();
    })();
    try { return await _initGeoInFlight; } finally { _initGeoInFlight = null; }
  }

  // Returns true only when it got as far as registering the fences.
  async function _initNativeGeofenceImpl() {
    const NG = nativeGeo();
    if (!NG) return false;
    // Respect an active self-pause on cold start: don't register geofences
    // or arm location updates while paused. Make sure native is actually
    // stopped (a stale service from before the pause, or a boot re-arm),
    // then let the auto-resume watcher bring it back when the pause ends.
    if (isPausedRow(myMember())) {
      // Persist the pause + tear down tracking without wiping stored
      // context/places (setPaused stops the FGS + unregisters fences).
      if (typeof NG.setPaused === 'function') {
        try { await NG.setPaused({ pausedUntil: String(new Date(myMember().paused_until).getTime()) }); } catch (_) {}
      } else {
        try { await NG.stopLocationUpdates(); } catch (_) {}
      }
      return false;
    }
    try {
      const avail = await NG.isAvailable();
      if (!avail || !avail.available) {
        console.info('NativeGeofence unavailable (Play Services status ' +
          (avail && avail.playServicesStatus) + '); falling back to JS path');
        return false;
      }
      const { data } = await S.sb.auth.getSession();
      const session = data && data.session;
      if (!session) return false;
      const me = S.members.find(m => m.id === S.myId);
      await NG.initialize({
        supabaseUrl: SB_URL,
        anonKey: SB_KEY,
        accessToken: session.access_token,
        refreshToken: session.refresh_token,
        userId: S.user.id,
        keepId: S.keepId,
        memberId: S.myId,
        memberName: (me && me.name) || 'Someone',
        memberAvatar: (me && me.avatar) || '📍',
        // The headless write path has no way to ask the database its
        // version, so mirror what checkSchemaCompatible already read.
        // boot() runs that before this, so it is populated by now; it
        // stays null if the read FAILED, and the native side ignores a
        // null rather than overwriting a good value with ignorance.
        schemaVersion: S.schemaVersion,
        // Seed native state with places we currently consider inside.
        // The receiver union-merges this with what it already has, so
        // ENTERs it captured while the app was closed are preserved.
        // Without this, Google Play Services' synthetic EXITs on
        // re-registration (fresh launch) and power-state transitions
        // (charging unplug) would be accepted as real "left <place>"
        // check-ins for places we were never inside this session.
        insidePlaceIds: Array.from(S.insidePlaces || [])
      });
      // GeofencingClient.addGeofences replaces any existing registration
      // with the same requestId, and PrefsStore.putPlace does the same
      // for the metadata — so re-seeding on every launch is safe and
      // also self-healing (picks up places added on other devices).
      // force: this is the authoritative arm for the session, so it must
      // not be swallowed by the throttle.
      await rearmGeofencesFromPlaces('app launch', true);
      S._nativeGeoReady = true;
      // Sweep anything the receiver couldn't deliver last session.
      // Fire-and-forget; success / failure is logged but not awaited.
      flushPendingCheckins();
      // Arm native breadcrumb logging here, on the SAME reliable path
      // that just registered geofences (permission is proven granted —
      // addGeofence requires it). startGPS arms it too; both are
      // idempotent. Doing it here means a device whose foreground GPS
      // watch is slow to start still gets breadcrumbs armed promptly.
      startNativeLocationUpdates();
      return true;
    } catch (e) {
      console.warn('initNativeGeofence failed', e);
      return false;
    }
  }

  async function syncNativeAddPlace(p) {
    const NG = nativeGeo();
    if (!NG || !p) return;
    try {
      await NG.addGeofence({
        id: p.id,
        name: p.name,
        icon: p.icon || '📍',
        lat: p.lat,
        lng: p.lng,
        radius: p.radius_m
      });
      // 4.11.1: no longer stamps _armedSig. It used to record the WHOLE of
      // S.places as armed after one fence, which certified any other
      // change that had reached S.places meanwhile, including one whose
      // own delta failed. The next resume now re-arms the full list once,
      // which is the path that proves it.
    } catch (e) { console.warn('NG.addGeofence', e); }
  }

  // Arm native breadcrumb logging (FusedLocationProvider → a receiver,
  // process-independent). Called once location permission is granted
  // (from startGPS, after the BG watcher is up). When this succeeds the
  // JS breadcrumb path stands down — native owns the trail so it keeps
  // recording while the WebView is suspended in the background.
  async function startNativeLocationUpdates() {
    const NG = nativeGeo();
    if (!NG || typeof NG.startLocationUpdates !== 'function') return;
    try {
      await NG.startLocationUpdates({ mode: S.trackingMode });
      S._nativeLocReady = true;
    } catch (e) { console.warn('NG.startLocationUpdates', e); }
  }

  async function syncNativeRemovePlace(id) {
    const NG = nativeGeo();
    if (!NG || !id) return;
    try {
      await NG.removeGeofence({ id });
      // No _armedSig stamp, for the reason in syncNativeAddPlace.
    } catch (e) { console.warn('NG.removeGeofence', e); }
  }

  // Drain any check-ins the native receiver couldn't POST earlier
  // (transient network at the moment of crossing). The plugin runs the
  // retry on a worker thread; we kick it off and forget. Toast on
  // success only when there were enough rows to be visible — a
  // single recovered crossing already shows up in the activity feed
  // via the receiver's INSERT, so we don't double-narrate.
  async function flushPendingCheckins() {
    const NG = nativeGeo();
    if (!NG || typeof NG.flushPending !== 'function') return;
    try {
      const res = await NG.flushPending();
      if (res && res.drained > 0) {
        console.info('drained ' + res.drained + ' pending checkin(s); ' +
          (res.remaining || 0) + ' still pending');
      }
    } catch (e) { console.warn('NG.flushPending', e); }
  }

  // Supabase JWTs expire (default ~1 hour). When supabase-js refreshes,
  // we mirror the new pair into SharedPreferences so the next ENTER/EXIT
  // the receiver handles while the app is dead uses a valid token.
  async function pushNativeTokens() {
    const NG = nativeGeo();
    if (!NG) return;
    try {
      const { data } = await S.sb.auth.getSession();
      const session = data && data.session;
      if (!session) return;
      await NG.setTokens({
        accessToken: session.access_token,
        refreshToken: session.refresh_token
      });
    } catch (e) { console.warn('NG.setTokens', e); }
  }

  // ── PUSH NOTIFICATIONS (Android, via FCM) ──────────────────────
  //
  // On the native shell we register with Firebase Cloud Messaging and
  // persist the per-device token onto our keep_members row. The
  // server side (a Supabase Edge Function `notify-checkin`, triggered
  // by a Database Webhook on `checkins` INSERT) reads tokens for all
  // *other* members in the same keep with notify_on_checkin = true and
  // sends an "Alice arrived at Home" notification via FCM HTTP v1.
  //
  // On the PWA / web path window.Capacitor.Plugins.PushNotifications is
  // undefined and we silently skip — service-worker push is a separate
  // (and lower-priority) road we'll pave later if/when it matters.
  function pushPlugin() {
    return window.Capacitor?.Plugins?.PushNotifications || null;
  }

  let _pushListenersBound = false;

  // fromSetupSheet: the user tapped Allow on the sheet's Notifications row,
  // which is the affirmative action the gate exists to wait for.
  async function initPushNotifications(fromSetupSheet) {
    const Push = pushPlugin();
    if (!Push) return;
    try {
      // Android 13+ surfaces a runtime POST_NOTIFICATIONS prompt;
      // pre-13 it's auto-granted from the manifest declaration.
      // Asked only from the setup sheet's tap (see "THE RULE" above
      // requestLocationPermission); launch only checks, and registers if
      // notifications are already allowed. Until 4.13.2 launch skipped
      // this whenever location was missing, so a phone that declined
      // location registered for push only through the Notifications row.
      const perm = fromSetupSheet ? await Push.requestPermissions()
        : (typeof Push.checkPermissions === 'function' ? await Push.checkPermissions() : null);
      if (!perm || perm.receive !== 'granted') {
        console.info('Push permission not granted: ' + (perm && perm.receive));
        return;
      }

      // Register the dedicated SOS notification channel (Android O+) so the
      // notify-checkin function's type='sos' push lands as a loud, max-
      // importance heads-up with sound + vibration, distinct from the
      // quieter arrived/left channel. Importance 5 = HIGH (heads-up);
      // visibility 1 = PUBLIC (shows on the lockscreen). Idempotent — the
      // OS updates the existing channel rather than duplicating it.
      if (typeof Push.createChannel === 'function') {
        try {
          await Push.createChannel({
            id: 'roamkeep_sos',
            name: 'SOS alerts',
            description: 'Emergency SOS alerts from your family.',
            importance: 5,
            visibility: 1,
            // No `sound` → the channel uses the default system notification
            // sound. (A `sound` value must name a res/raw file; a bogus one
            // would leave the channel silent.)
            vibration: true,
            lights: true
          });
        } catch (e) { console.warn('createChannel roamkeep_sos', e); }

        // Arrived/left alerts. The edge function has always sent these on
        // channel `<brand>_places`, but nothing ever created it — so
        // Android had no such channel and the Firebase SDK quietly
        // delivered them on its own `fcm_fallback_notification_channel`,
        // which shows up as "Miscellaneous" in notification settings and
        // can't be tuned separately from anything else. Creating it puts
        // place alerts under their own name at DEFAULT importance (3:
        // notifies without a heads-up banner, deliberately quieter than
        // SOS above).
        try {
          await Push.createChannel({
            id: 'roamkeep_places',
            name: 'Place alerts',
            description: 'When family arrive at or leave a saved place.',
            importance: 3,
            visibility: 1,
            vibration: true
          });
        } catch (e) { console.warn('createChannel roamkeep_places', e); }

        // v17: "<name> wants to join" and "<child> asked to delete their
        // account", on owners' phones. Its own channel so muting place
        // alerts can't silence a request only an owner can answer.
        try {
          await Push.createChannel({
            id: 'roamkeep_family',
            name: 'Requests for owners',
            description: 'When someone asks to join your Keep, or a child asks to delete their account. Owners only.',
            importance: 3,
            visibility: 1,
            vibration: true
          });
        } catch (e) { console.warn('createChannel roamkeep_family', e); }
      }

      // Listeners must be added BEFORE register() — the registration
      // event fires synchronously on the native side once FCM hands us
      // a token, and we don't want to miss it on a cold start.
      //
      // Added once per page. This function runs from launch AND from the
      // setup sheet, and again after every sign-in without a reload; each
      // run used to add another set, so one token event upserted N times.
      if (!_pushListenersBound) {
        _pushListenersBound = true;
        Push.addListener('registration', async (token) => {
          if (!token || !token.value || !S.myId || !S.keepId) return;
          try {
            // keep_member_push, not keep_members: that row is readable across
            // the whole keep and RLS cannot restrict columns, so a token there
            // was a token every relative could read. Upsert because the row
            // may not exist yet on a first run.
            await S.sb.from('keep_member_push')
              .upsert({
                member_id: S.myId,
                keep_id: S.keepId,
                fcm_token: token.value,
                updated_at: new Date().toISOString()
              }, { onConflict: 'member_id' });
          } catch (e) {
            console.warn('persist fcm_token failed', e);
          }
        });

        Push.addListener('registrationError', (err) => {
          console.warn('FCM registration error', err);
        });

        // Foreground delivery. The realtime channel already shows a toast
        // for the underlying check-in (see subscribeRT), so we don't add
        // a second in-app toast here. The OS still drops the notification
        // banner per capacitor.config.ts presentationOptions.
        Push.addListener('pushNotificationReceived', (n) => {
          console.info('push received (fg)', n?.title || n?.notification?.title);
        });

        // Tap-from-tray (cold start or backgrounded). data.member_id is
        // the actor we want to focus on the map.
        Push.addListener('pushNotificationActionPerformed', (a) => {
          const data = a?.notification?.data || {};
          if (data.member_id) focusMember(data.member_id);
        });
      }

      await Push.register();
    } catch (e) {
      console.warn('initPushNotifications failed', e);
    }
  }

  // ── LAUNCH ─────────────────────────────────────────────────────
  /**
   * Clear the "Disconnected this device" marker once the member is back.
   *
   * The status lives on the MEMBER row, not on a device, so the honest
   * moment to retract it is when any of that member's devices opens the
   * app — that device is the evidence. Restores the column default rather
   * than an empty string, so a retracted marker is indistinguishable from
   * a row that never carried one.
   *
   * Filtered on the old value as well as the id, so a status that changed
   * underneath us — an SOS raised from another device between the read and
   * the write — is never clobbered by this.
   */
  async function clearDisconnectedStatus() {
    const me = myMember();
    if (!me || me.status !== STATUS_DISCONNECTED) return;
    try {
      const { error } = await S.sb.from('keep_members')
        .update({ status: STATUS_DEFAULT, online: true })
        .eq('id', S.myId)
        .eq('status', STATUS_DISCONNECTED);
      if (error) return;               // leave good state alone on failure
      me.status = STATUS_DEFAULT;
      me.online = true;
      renderMembers();
    } catch (_) { /* best-effort, exactly like the write that set it */ }
  }

  // Launch opens the setup sheet up to 1.2 s after launchApp returns (the
  // deferred check below), so "launchApp has returned" is not "no sheet is
  // coming". Settled is.
  let _settleWaiters = [];
  function markLaunchSettled() {
    S._launchSettled = true;
    _settleWaiters.splice(0).forEach((f) => f());
  }
  const launchSettled = () => (S._launchSettled ? Promise.resolve()
    : new Promise((r) => _settleWaiters.push(r)));

  async function launchApp() {
    S._launchSettled = false;
    show('s-app');
    // Don't passively show the join code in the header anymore — it's now
    // only revealed (and rotatable) inside the owner-only Invite modal.
    $('hdr-sub').textContent = S.keepName;
    // Show which server this device is bound to — with one app talking to
    // many backends, "which one am I on?" is a real question — but the
    // answer now lives in the cog sheet, which fills it in when opened.
    // Setting it here too would be two places to keep in step for a value
    // nobody can see until the sheet is up.
    // Sequential, not Promise.all: loadPlaces seeds insidePlaces from the
    // caller's own member row, so it needs loadMembers to have landed.
    await loadTwice(loadMembers);
    // Retract the disconnect marker now this device is demonstrably back.
    // Nothing used to clear it, so a reconnected member sat at
    // "Disconnected this device" forever — and because the member list
    // shows a PAUSED member's computed status ahead of the stored one,
    // pausing appeared to fix it and resuming brought it straight back.
    await clearDisconnectedStatus();
    await loadTwice(loadCheckins);
    await loadTwice(loadPlaces);
    // After loadMembers (needs S.myId) and loadPlaces (the sheet lists
    // places). Failure leaves the last known set alone and simply means
    // nothing is muted this session — the server-side filters still hold,
    // so the worst case is a toast that should have been suppressed.
    await loadNotifyPrefs();
    warnIfEmpty();
    initMap();
    subscribeRT();
    pruneOwnHistory();   // trim our own breadcrumbs older than 24h
    // Permissions (4.13.2). Launch and resume only CHECK them; the one thing
    // that asks is a tap on Allow in the setup sheet (see "THE RULE" above
    // requestLocationPermission). With something missing the app runs
    // without it and says so in a banner; a family member who declines
    // location can still see everyone else.
    //
    // initNativeGeofence runs either way: it writes the native context the
    // headless receivers need, and arms nothing until permission exists,
    // which is the state setupFixLocation (or a grant made in system
    // settings, through reconcileSetup) repairs.
    const _st0 = isNative() ? await setupStatus() : null;
    // 4.11.1: before startGPS below, so the app's own location writes are
    // stopped from the first fix when notifications are off. At launch it
    // restarts nothing itself; startGPS below does that.
    if (_st0) await applyDisclosureState(_st0, true);

    // Initialise the native geofence plugin *before* starting the BG
    // location watcher. Otherwise the first few GPS fixes (which the
    // BG plugin emits with wide accuracy) can race in before
    // S._nativeGeoReady flips, and the JS-path checkGeofenceTransitions
    // writes spurious arrived/left check-ins for every overlapping
    // place at the user's home location. Native plugin takes tens of
    // ms; it's well worth the wait to keep the DB clean.
    await initNativeGeofence();
    // Push registration is independent of geofence wiring; we kick it
    // off without awaiting because the FCM token can take a beat to
    // arrive (network round-trip), and we don't want to block startGPS.
    // Registers only if notifications are already allowed; it never asks.
    initPushNotifications();
    // Load the saved tracking mode before starting GPS so the first
    // watcher is armed with the right distanceFilter.
    await loadTrackingMode();
    startGPS();

    // Seed the background-permission watermark so reconcileSetup can spot
    // the transition to granted, then open the setup sheet if something it
    // asks for has newly gone missing (setupNewlyMissing). Deferred a beat
    // so the map is up first, behind it.
    setTimeout(async () => {
      try {
        const st = await setupStatus();
        _hadBackgroundLocation = st ? !!st.backgroundLocation : null;
        if (st) await applyDisclosureState(st);
        // 4.13.0: Physical activity is optional, so on its own it would never
        // open the sheet, and a phone that updated would never be asked. Ask
        // once, on the first launch that finds it missing; never again.
        const askActivity = !!st && st.activityRecognition === false
          && !(await prefGet(ACTIVITY_ASKED_KEY));
        if ((st && await setupNewlyMissing(st)) || askActivity) {
          if (askActivity) await prefSet(ACTIVITY_ASKED_KEY, '1');
          await openSetup();
        }
      } finally {
        // The last moment launch may open a sheet. Anything that wants to
        // open one of its own (the invite after creating a Keep, a role
        // notice) waits for this, then for whatever is open to close.
        markLaunchSettled();
      }
    }, 1200);
    // If we launched into an active self-pause, make sure native is torn
    // down and the auto-resume timer is armed. No-op when not paused.
    reconcileMyPause();
    // Timers and the battery listener once per page, like bindResumeHandler:
    // launchApp runs again after a sign-out and sign-in without a reload, and
    // each run used to stack another set.
    if (!S._timersBound) {
      S._timersBound = true;
      trackBattery();
      setInterval(renderMembers, 60000);
      // Keep the activity feed's relative stamps ("12m ago") ticking
      // while they're still in the relative window; once they cross the
      // 1h mark formatActivityTime switches to a static absolute time.
      setInterval(renderCheckins, 60000);
      // A phone that stops reporting mid-drive turns grey (4.13.0). No event
      // says so; only time passing does.
      setInterval(motionChanged, 30000);
      // Re-evaluate the Live/Stale header badge every 30 s. The badge
      // also updates immediately on every pushLocation, but a periodic
      // tick is what catches the transition Live → Stale during long
      // backgrounded stretches.
      setInterval(refreshLiveBadge, 30000);
    }
    refreshLiveBadge();

    // Android WebView suspends the realtime WebSocket when the app is
    // backgrounded, and Supabase realtime doesn't replay missed events.
    // Refetch members/checkins/places on resume so the UI catches up
    // with anything the native plugin (or other family members) posted
    // while we were backgrounded. Also force a fresh GPS fix so the
    // PWA / no-native-plugin path's checkGeofenceTransitions re-runs
    // against the current coords.
    if (!S._resumeBound) {
      S._resumeBound = true;
      bindResumeHandler();
    }
  }

  // Foregrounding on Android fires BOTH Capacitor's appStateChange and
  // the WebView's visibilitychange, so bindResumeHandler's two listeners
  // both call this, back to back, on every single resume. That was
  // survivable while everything here was either idempotent or covered by
  // ARM_THROTTLE_MS — but the re-arm below deliberately passes force,
  // and neither caller has recorded a new _armedSig yet when the other
  // runs its comparison, so both arm. Two "geo: armed N fence(s)" lines
  // one second apart, and two rounds of synthetic Play Services
  // transitions to go with them.
  //
  // Collapse them into one run. This also halves the resume refetch and
  // drops a duplicate high-accuracy GPS fix that has been happening on
  // every resume since the handler was written.
  let _onResumeInFlight = null;

  function onResume() {
    if (_onResumeInFlight) return _onResumeInFlight;
    _onResumeInFlight = _onResumeImpl().finally(() => { _onResumeInFlight = null; });
    return _onResumeInFlight;
  }

  // Refetch state from Supabase and force a fresh GPS fix so that
  // geofence transitions missed during background suspension fire as
  // soon as the user returns to the app.
  async function _onResumeImpl() {
    if (!S.keepId) return;

    // An SOS still waiting for the server goes first — coming back to the
    // app is the likeliest moment the connection has returned.
    if (_sosPending) sendPendingSos();

    // Settings changes made outside the app (notably "Allow all the
    // time", which from API 30 can only be granted in Settings) come back
    // to us here or nowhere. This also re-arms geofences that were
    // registered while background permission was missing — without it
    // they stay inert until a reboot.
    reconcileSetup();

    // Stale-watcher detection. If pushLocation hasn't run in > 3 min
    // the BG-geolocation foreground service is almost certainly dead
    // (doze, OEM battery saver, or it just got OOM-killed during a
    // long car trip). Re-add the watcher, reconnect realtime, flush
    // the tile cache — together that's what "force quit and reopen"
    // does, but transparently. Without this, the app on resume shows
    // a white map at the old viewport because tiles are keyed off
    // stale coords and nothing is pushing fresh ones.
    const STALE_MS = 3 * 60 * 1000;
    const stale = !S.lastFixMs || (Date.now() - S.lastFixMs > STALE_MS);
    if (stale && isNative()) {
      // Realtime channel: the WebSocket dies during long background
      // stretches and supabase-js doesn't auto-reconnect. Resubscribe.
      if (S.channel) {
        try { S.sb.removeChannel(S.channel); } catch (_) {}
        S.channel = null;
        subscribeRT();
      }
      // The trail channel died with it; bring it back if a live trail is up.
      if (_trailChannelFor) {
        const id = _trailChannelFor;
        unsubscribeTrail();
        subscribeTrail(id);
      }
      // Drop the tile cache. Not because the tiles are wrong — they are
      // keyed zoom/x/y, so they never are — but because the viewport may
      // have moved hundreds of km and none of them will be wanted again.
      S.tiles = {};
      // Restart the watcher (fire-and-forget; the new watcher will
      // push a fresh fix via pushLocation, which clears the stale
      // badge and re-centers the map).
      restartGPS();
    }

    // Self-heal native breadcrumb logging: if it never armed at launch,
    // arming it here on resume (which also (re)starts the foreground
    // service) gets it going. Idempotent. Skipped while self-paused — the
    // native side would refuse anyway, but don't even ask.
    if (isNative() && !S._nativeLocReady && !isPausedRow(myMember())) startNativeLocationUpdates();
    // Reconcile pause with native each resume (covers a pause that elapsed
    // while backgrounded, or a resume triggered on another device).
    reconcileMyPause();

    // Whether THIS refetch read the place list; the re-arm below keys on it.
    let placesOk = false;
    try {
      // Same ordering constraint as launch — loadPlaces reads S.members.
      // Promise.all raced them, so on resume insidePlaces could be seeded
      // from a member row that had not arrived yet.
      await loadTwice(loadMembers);
      [, placesOk] = await Promise.all([loadTwice(loadCheckins), loadTwice(loadPlaces)]);
      // Realtime is dropped while backgrounded, so a preference changed
      // on this person's other device only arrives via this refetch.
      await loadNotifyPrefs();
      warnIfEmpty();
    } catch (e) { console.warn('resume refetch', e); }

    // Re-arm if the place set moved while we were backgrounded.
    //
    // A place added on ANOTHER device reaches us two ways: the keep_places
    // realtime event (which arms it immediately), or the loadPlaces above.
    // But Android's WebView suspends the realtime WebSocket while the app
    // is backgrounded and Supabase does not replay missed events — so for
    // the common case (someone else adds a place while your app is not in
    // the foreground) only the refetch ever sees it. That path updated
    // S.places, the map and the Places list but never told the OS, so the
    // place looked present on the device while no fence existed for it:
    // breadcrumbs kept recording straight through it and no arrived/left
    // ever fired. The journal's tell is a "geo: armed N fence(s)" line
    // that never reappears after launch.
    //
    // Only on an actual difference. Re-registering identical fences makes
    // Play Services emit synthetic transitions, which is the thing
    // insidePlaceIds exists to paper over — don't manufacture more of it.
    // _armedSig === null means we have never armed — which includes the
    // device that had no places at all at launch, so the FIRST place the
    // family ever creates has to arm from here too.
    //
    // 4.11.1: keyed on THIS refetch succeeding, not on the list being
    // non-empty. The old length guard skipped exactly the case the prune
    // exists for: the family's last place deleted while this phone was in
    // the background, which then kept its fence and went on filing
    // check-ins for a place that no longer existed. And a refetch that
    // FAILED left an older S.places behind, which must not be armed as if
    // it were current.
    //
    // 4.13.2: not while location is off. Nothing can be armed then, and each
    // try only journalled "stored but NOT armed" again, at every resume.
    // Location coming back re-arms the whole current list
    // (applyDisclosureState), so nothing is lost by waiting.
    if (isNative() && placesOk && !isPausedRow(myMember()) && !S._locationOff) {
      if (placesSignature() !== _armedSig) {
        await rearmGeofencesFromPlaces('places changed while backgrounded', true);
      }
    }
    // Drain any check-ins the receiver couldn't deliver while the app
    // was backgrounded (transient network at the moment of crossing).
    // The receiver itself drains on every fire, but if the network
    // recovers between transitions the queue would otherwise wait for
    // the next OS wake — resume is the natural moment to sweep.
    flushPendingCheckins();
    // Try to get a fresh position so checkGeofenceTransitions re-runs
    // with current coords. Uses @capacitor/geolocation in native, web
    // geolocation as fallback. Silent on failure — realtime + refetch
    // still cover the common case.
    // Same implicit-request trap as startGPS: getCurrentPosition raises the
    // system dialog by itself if permission is missing. Skip the whole
    // block, not just the Capacitor branch — falling through to
    // navigator.geolocation would prompt via the WebView instead.
    if (!(await haveLocation())) return;
    try {
      const Geo = window.Capacitor?.Plugins?.Geolocation;
      if (Geo && typeof Geo.getCurrentPosition === 'function') {
        const pos = await Geo.getCurrentPosition({ enableHighAccuracy: true, maximumAge: 0, timeout: 15000 });
        if (pos?.coords) pushLocation(pos.coords.latitude, pos.coords.longitude, pos.timestamp,
          pos.coords.speed, pos.coords.accuracy);
      } else if (navigator.geolocation) {
        navigator.geolocation.getCurrentPosition(
          (pos) => pushLocation(pos.coords.latitude, pos.coords.longitude, pos.timestamp,
            pos.coords.speed, pos.coords.accuracy),
          () => {},
          { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 }
        );
      }
    } catch (_) { /* best-effort */ }
  }

  // Subscribes to both Capacitor's native App.appStateChange (reliable
  // on Android) and the HTML visibilitychange event (PWA path). We keep
  // both so PWA users get the same behaviour.
  function bindResumeHandler() {
    const App = window.Capacitor?.Plugins?.App;
    if (App && typeof App.addListener === 'function') {
      try {
        App.addListener('appStateChange', (state) => {
          if (state && state.isActive) onResume();
        });
      } catch (e) { console.warn('App.addListener failed', e); }
    }
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') onResume();
    });
  }

  // These return true only on a real success, because a failure must not
  // touch S.members / S.checkins.
  //
  // `S.members = data || []` looks harmless and is not: on any error
  // supabase-js returns { data: null, error }, so a single dropped request
  // — the network still coming up as the app is foregrounded is the usual
  // one — replaced the whole family with an empty array. Nothing surfaced
  // it. What the user then saw was worse than an empty list: the
  // keep_members realtime handler pushes an unknown member back into
  // S.members whenever one arrives, so the family repopulated ONE AT A
  // TIME as each device happened to post a live pin. The app showed a
  // believable but wrong subset of the family, and healed itself over
  // minutes, which is exactly the shape of a bug nobody can reproduce.
  // Same defect wiped the activity feed. loadPlaces already got this right.
  async function loadMembers() {
    const { data, error } = await S.sb.from('keep_members').select('*')
      .eq('keep_id', S.keepId).order('created_at');
    if (error) { console.warn('loadMembers', error); return false; }
    // v17: a join awaiting approval is readable by everyone already in the
    // Keep, but it is not a member yet. `approved` is absent before v17,
    // and absent means in.
    const rows = data || [];
    S.members = rows.filter(m => m.approved !== false);
    S.pending = rows.filter(m => m.approved === false);
    renderMembers();
    // What each of them is doing (4.13.0). Not awaited: the list is drawn,
    // and the badges follow when the breadcrumbs land.
    readMotion(S.members.map(m => m.id));
    syncSosFromRow();
    checkMyRole();   // a role change made while this phone wasn't looking
    checkResetNotice();   // likewise a reset code made or used for this account
    return true;
  }

  async function loadCheckins() {
    const { data, error } = await S.sb.from('checkins').select('*')
      .eq('keep_id', S.keepId).order('created_at', { ascending: false }).limit(40);
    if (error) { console.warn('loadCheckins', error); return false; }
    S.checkins = data || [];
    renderCheckins();
    return true;
  }

  // Preserving state covers a resume, where there was something to keep.
  // A cold start has nothing to fall back on, so one transient failure
  // still leaves an empty family list — retry once before giving up.
  // Catches as well as retries. A loader that REJECTS rather than returning
  // false would otherwise propagate out of launchApp, which has no
  // try/catch around these — aborting the launch before initMap,
  // subscribeRT, initNativeGeofence and startGPS, leaving a blank app with
  // no tracking. That is the failure mode most likely when the network is
  // genuinely down, which is exactly what this retry exists for.
  async function loadTwice(fn) {
    try { if (await fn()) return true; } catch (e) { console.warn('load failed', e); }
    await new Promise(r => setTimeout(r, 1500));
    try { return await fn(); } catch (e) { console.warn('load failed on retry', e); return false; }
  }

  // Only complain when there is genuinely nothing to show. On a resume the
  // previous data is still on screen and correct, so a network blip should
  // stay quiet rather than train people to ignore the toast.
  function warnIfEmpty() {
    if (!S.members.length) toast('Couldn’t reach your family server. Reopen the app to retry.', 'err');
  }

  async function loadPlaces() {
    const { data, error } = await S.sb.from('keep_places').select('*')
      .eq('keep_id', S.keepId).order('created_at');
    if (error) { console.warn('loadPlaces', error); return false; }
    S.places = data || [];
    // 4.11.1: this session has read the authoritative list at least once,
    // so an empty S.places means "the family has no places" and must reach
    // the native side, rather than "not loaded yet" (see
    // rearmGeofencesFromPlaces).
    S._placesLoaded = true;
    // Seed insidePlaces from the current member row so reopening
    // the app after being inside a place doesn't re-fire 'arrived'. Not
    // from a last_place_id the member's own position contradicts (see
    // checkedInPlace): this set is handed to the native side at launch.
    const at = checkedInPlace(S.members.find(m => m.id === S.myId));
    if (at) S.insidePlaces.add(at.id);
    renderPlaces();
    // The cards say where people are in terms of places, and at launch they
    // were drawn before this list arrived: everyone read as coordinates
    // until a pin update or the minute's redraw. Their driving or walking
    // line needs it too (the nearest place, and a stop inside one).
    renderMembers();
    return true;
  }

  // ── PER-PLACE NOTIFICATION PREFERENCES ─────────────────────────
  //
  // EXCEPTION ROWS ONLY: a row means "don't tell me about this person at
  // this place". No row means notify. So an empty set is exactly the
  // behaviour that existed before the feature, and nothing needs
  // migrating or defaulting.
  //
  // Held as a Set of 'subjectMemberId|placeId' — membership is the only
  // question ever asked of it.
  const prefKey = (subjectId, placeId) => subjectId + '|' + placeId;

  const isMuted = (subjectId, placeId) =>
    !!(S.notifyPrefs && S.notifyPrefs.has(prefKey(subjectId, placeId)));

  async function loadNotifyPrefs() {
    if (!S.myId) return false;
    const { data, error } = await S.sb.from('keep_notify_prefs')
      .select('subject_member_id,place_id')
      .eq('member_id', S.myId);
    // NEVER let a failed read overwrite good state. `= data || []` on a
    // failed request is what once replaced a whole family with an empty
    // list and then refilled it one realtime event at a time, showing a
    // plausible but wrong household that healed itself over minutes.
    // Here the equivalent would be silently un-muting everything.
    if (error) { console.warn('loadNotifyPrefs', error); return false; }
    S.notifyPrefs = new Set((data || []).map(r => prefKey(r.subject_member_id, r.place_id)));
    // 4.11.5: the place rows are drawn by loadPlaces, which runs first, so
    // they said "🔔 Everyone" over a mute the sheet showed, until something
    // else redrew them. Redraw from the Set, as the realtime handler does,
    // once there is a list to draw (renderPlacesIfMembersChanged).
    if (S._placesLoaded) renderPlaces();
    if (S.placeNotifyFor) renderPlaceNotifySheet();
    return true;
  }

  // Should a check-in about `subjectId` at `placeId` reach me at all?
  // Mirrors checkin_recipients() / my_checkin_feed in SQL — this copy
  // exists only for the in-app toast, which never goes near the server.
  function shouldAnnounce(ci) {
    if (!ci || ci.member_id === S.myId) return false;
    if (ci.type === 'sos') return true;              // never muteable
    const me = myMember();
    if (me && me.notify_on_checkin === false) return false;   // global mute
    if (!ci.place_id) return true;                   // manual / pre-v13
    return !isMuted(ci.member_id, ci.place_id);
  }

  // ── REALTIME ───────────────────────────────────────────────────
  // True while leaveKeep runs, so our own DELETE is not mistaken for a removal.
  let _leaving = false;

  // An owner removed this member while the app was open. Stop tracking for a
  // membership that no longer exists and go back to the join screen.
  async function onRemovedFromKeep() {
    toast('You are no longer in this Keep', 'err');
    await teardownNative();
    unsubscribeTrail();
    if (S.channel) { try { S.sb.removeChannel(S.channel); } catch (_) {} S.channel = null; }
    setTimeout(() => location.reload(), 1500);
  }

  function subscribeRT() {
    S.channel = S.sb.channel('keep:' + S.keepId)
      .on('postgres_changes', {
        event: '*', schema: 'public', table: 'keep_members',
        filter: 'keep_id=eq.' + S.keepId
      }, (p) => {
        // A member left or was removed. p.new is empty on DELETE, and this
        // handler used to stop there — so a removed member stayed on every
        // open map until that phone happened to refetch.
        if (p.eventType === 'DELETE') {
          const gone = p.old && p.old.id;
          if (!gone) return;
          if (gone === S.myId) { if (!_leaving) onRemovedFromKeep(); return; }
          S.members = S.members.filter(m => m.id !== gone);
          _motion.delete(gone);
          // A join declined by another owner, or withdrawn by its sender.
          S.pending = S.pending.filter(m => m.id !== gone);
          renderMembers();
          renderPins();
          return;
        }
        const c = p.new;
        if (!c || !c.id) return;
        // v17: someone waiting for an owner. Held apart from the family
        // (renderPending, owners only), and never a pin or a "joined".
        if (c.approved === false) {
          const j = S.pending.findIndex(m => m.id === c.id);
          if (j >= 0) S.pending[j] = c; else S.pending.push(c);
          renderPending();
          return;
        }
        // Approved, here or by another owner: that is when they join.
        const wasPending = S.pending.some(m => m.id === c.id);
        if (wasPending) S.pending = S.pending.filter(m => m.id !== c.id);
        const i = S.members.findIndex(m => m.id === c.id);
        if (i >= 0) {
          const prev = S.members[i];
          if (!prev.sos && c.sos && c.id !== S.myId) toast('🆘 ' + c.name + ' sent an SOS!', 'bad');
          if (c.battery <= 15 && prev.battery > 15 && c.id !== S.myId)
            toast('🪫 ' + c.name + "'s battery is at " + c.battery + '%');
          const pausedChanged = (prev.paused_until || null) !== (c.paused_until || null);
          S.members[i] = c;
          // If MY pause state changed elsewhere (resumed on another device,
          // or the pause lapsed), bring native tracking back in line.
          if (c.id === S.myId && pausedChanged) reconcileMyPause();
          // Likewise an SOS raised or cancelled on my other device.
          if (c.id === S.myId && !!prev.sos !== !!c.sos) syncSosFromRow();
          // An owner changed what I may do: say so (checkMyRole).
          if (c.id === S.myId && (prev.role !== c.role || prev.member_type !== c.member_type)) checkMyRole();
        } else {
          S.members.push(c);
          // Only announce an actual join. The "not in S.members" branch
          // also catches UPDATE events that race ahead of loadMembers()
          // on launch/resume — those would otherwise toast "undefined
          // joined" because the row hadn't been seen yet (and, mid-race,
          // S.myId may not be set, so it wouldn't even be filtered as
          // self). Gate on eventType INSERT + a real name + a known
          // self-id so only genuine new members get a greeting.
          if ((p.eventType === 'INSERT' || wasPending) && c.name && S.myId && c.id !== S.myId) {
            toast('👋 ' + c.name + ' joined!', 'ok');
          }
        }
        renderMembers();
        renderPins();
        notePin(c);
      })
      .on('postgres_changes', {
        event: 'INSERT', schema: 'public', table: 'checkins',
        filter: 'keep_id=eq.' + S.keepId
      }, (p) => {
        const ci = p.new;
        if (!ci) return;
        S.checkins.unshift(ci);
        renderCheckins();
        // The live trail grows as they move; its stops have to keep up, or
        // the drop-off they just made would not cut the drive on the map.
        if (S.trailCheckins && S.trailMemberId === ci.member_id
            && (ci.type === 'arrived' || ci.type === 'left')) {
          S.trailCheckins = S.trailCheckins.concat(ci);
          S.trailStops = stopsFrom(S.trailCheckins);
          updateTrailPill();
          scheduleDraw();
        }
        // The activity list still shows everything — it is a log. Only
        // the interruption is gated. Before v13 this toast consulted no
        // preference at all, not even the existing global mute, so a
        // member who had turned notifications off still got popped at
        // whenever anyone moved while their app was open.
        if (shouldAnnounce(ci)) {
          toast((ci.type === 'sos' ? '🆘 ' : '📍 ') + ci.member_name + ': ' + ci.place,
                ci.type === 'sos' ? 'bad' : 'ok');
        }
      })
      .on('postgres_changes', {
        event: '*', schema: 'public', table: 'keep_places',
        filter: 'keep_id=eq.' + S.keepId
      }, (p) => {
        if (p.eventType === 'DELETE') {
          const gone = p.old && p.old.id;
          S.places = S.places.filter(pl => pl.id !== gone);
          S.insidePlaces.delete(gone);
          // Mirror the delete to the native geofence registry so the
          // OS stops firing transitions for places that were removed
          // (including ones removed on another family member's device).
          if (gone) syncNativeRemovePlace(gone);
        } else {
          const row = p.new;
          if (!row) return;
          const i = S.places.findIndex(pl => pl.id === row.id);
          if (i >= 0) S.places[i] = row;
          else S.places.push(row);
          // INSERT *and* UPDATE go through addGeofence — Google Play
          // Services replaces any existing registration with the same
          // requestId, so an edited radius or moved pin is applied
          // atomically.
          syncNativeAddPlace(row);
        }
        renderPlaces();
        // Member cards say where each person is IN TERMS OF PLACES, so a
        // place added or removed changes what those lines should read —
        // "1.4 km from Home" becomes "At School" the moment School
        // exists. Without this they keep the old wording until something
        // else happens to re-render them.
        renderMembers();
        scheduleDraw();
      })
      .on('postgres_changes', {
        event: '*', schema: 'public', table: 'keep_notify_prefs',
        filter: 'keep_id=eq.' + S.keepId
      }, (p) => {
        // RLS means only my own rows reach me, but the filter is on
        // keep_id (that is all the realtime filter can express), so check
        // member_id here too rather than trusting the stream's shape.
        const row = p.eventType === 'DELETE' ? p.old : p.new;
        if (!row || !S.myId || row.member_id !== S.myId) return;
        const k = prefKey(row.subject_member_id, row.place_id);
        if (p.eventType === 'DELETE') S.notifyPrefs.delete(k);
        else S.notifyPrefs.add(k);
        // Only redraws the summary counts; the sheet, if open, re-reads
        // from the same Set.
        renderPlaces();
        if (S.placeNotifyFor) renderPlaceNotifySheet();
      })
      .subscribe((s) => {
        const live = s === 'SUBSCRIBED';
        const dot = $('live-dot');
        if (dot) dot.className = 'live-dot' + (live ? '' : ' dead');
        const lbl = $('live-lbl');
        if (lbl) lbl.textContent = live ? 'Live' : 'Reconnecting…';
      });
  }

  // ── LIVE TRAIL CHANNEL ─────────────────────────────────────────
  //
  // Breadcrumbs stream only for the member whose 24h trail is on screen,
  // and only while it is. They used to arrive for EVERY member, all the
  // time, on the main channel: the busiest table in the database (a row per
  // fix per moving member), each event authorised per subscriber by
  // Realtime and each one a message against the family's plan quota — and
  // the handler then discarded every row not for the trail being shown,
  // which was usually none.
  let _trailChannel = null;
  let _trailChannelFor = null;

  function subscribeTrail(memberId) {
    if (_trailChannelFor === memberId && _trailChannel) return;
    unsubscribeTrail();
    if (!memberId || !S.sb) return;
    _trailChannelFor = memberId;
    _trailChannel = S.sb.channel('trail:' + memberId)
      .on('postgres_changes', {
        event: 'INSERT', schema: 'public', table: 'location_history',
        filter: 'member_id=eq.' + memberId
      }, (p) => {
        const row = p.new;
        if (!row || row.member_id !== S.trailMemberId) return;
        // Same shape as the fetched rows, speed included — a live-extended
        // trail whose tail rows lack speed would classify differently from
        // the same trail after a reload.
        S.trail.push({ lat: row.lat, lng: row.lng, speed: row.speed,
                       recorded_at: row.recorded_at });
        updateTrailPill();
        // The same row keeps their badge current between reads.
        if (addMotionPoints(row.member_id, [row])) motionChanged();
        scheduleDraw();
      })
      .subscribe();
  }

  function unsubscribeTrail() {
    if (_trailChannel && S.sb) { try { S.sb.removeChannel(_trailChannel); } catch (_) {} }
    _trailChannel = null;
    _trailChannelFor = null;
  }

  // ── CANVAS TILE MAP ────────────────────────────────────────────

  // The map's size, cached. ll2px/px2ll run for every trail point and every
  // pin on every frame, and they used to read clientWidth/clientHeight each
  // time — interleaved with renderPins' DOM insertions, which forced a
  // synchronous layout per pin while panning. Kept current by the
  // ResizeObserver in initMap; re-read lazily while still unknown (0).
  let _mapW = 0, _mapH = 0;
  function mapSize() {
    if (!_mapW || !_mapH) {
      const wrap = $('map-wrap');
      if (wrap) { _mapW = wrap.clientWidth; _mapH = wrap.clientHeight; }
    }
    return [_mapW, _mapH];
  }

  // Coalesce redraws to one per animation frame. Touch moves, wheel ticks,
  // every tile's onload and every GPS fix each called drawMap() directly,
  // so a single frame could redraw — and rebuild every pin — many times.
  let _drawQueued = false;
  function scheduleDraw() {
    if (_drawQueued) return;
    _drawQueued = true;
    requestAnimationFrame(() => { _drawQueued = false; drawMap(); });
  }

  // Web Mercator, both ways, in world pixels at the current zoom. Written
  // once: ll2px, px2ll and the pan handlers all go through these, and the
  // pan handlers kept their own degrees-per-pixel shortcut before.
  function toWorld(lat, lng) {
    const size = Math.pow(2, S.mZoom) * TILE_SIZE;
    const r = lat * Math.PI / 180;
    return {
      x: (lng + 180) / 360 * size,
      y: (1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * size
    };
  }

  function fromWorld(wx, wy) {
    const size = Math.pow(2, S.mZoom) * TILE_SIZE;
    const t = Math.PI - 2 * Math.PI * wy / size;
    return {
      lat: (180 / Math.PI) * Math.atan(0.5 * (Math.exp(t) - Math.exp(-t))),
      lng: wx / size * 360 - 180
    };
  }

  function ll2px(lat, lng) {
    const [W, H] = mapSize();
    const c = toWorld(S.mLat, S.mLng);
    const p = toWorld(lat, lng);
    return { x: W / 2 + (p.x - c.x), y: H / 2 + (p.y - c.y) };
  }

  // Inverse Web Mercator: pixel offset within #map-wrap → {lat, lng}.
  function px2ll(px, py) {
    const [W, H] = mapSize();
    const c = toWorld(S.mLat, S.mLng);
    return fromWorld(c.x + (px - W / 2), c.y + (py - H / 2));
  }

  // The centre after dragging (dx, dy) screen pixels from a gesture that
  // began centred on (lat0, lng0), so the map moves exactly with the finger.
  // In world pixels, not degrees: the old shortcut scaled BOTH axes by
  // cos(latitude), which is right for latitude and wrong for longitude —
  // a sideways drag moved the map cos(lat) of the way (83% in Sydney, 64%
  // at 50°), so the map slid out from under the finger.
  function panFrom(lat0, lng0, dx, dy) {
    const c = toWorld(lat0, lng0);
    return fromWorld(c.x - dx, c.y - dy);
  }

  function initMap() {
    const canvas = $('map-canvas');
    const wrap = $('map-wrap');
    _mapW = wrap.clientWidth;
    _mapH = wrap.clientHeight;
    canvas.width = _mapW;
    canvas.height = _mapH;
    S.mapCtx = canvas.getContext('2d');
    // Listeners once per page. launchApp runs again after a sign-out and
    // sign-in without a reload, and every run used to stack another set of
    // touch, mouse and window handlers onto the same map.
    if (S._mapBound) { drawMap(); return; }
    S._mapBound = true;

    // Long-press → drop-a-pin to add a place anywhere on the map.
    // 550 ms is short enough to feel responsive, long enough not to
    // collide with the start of a pan gesture. Movement past
    // LONG_PRESS_SLOP_PX cancels — that's a drag, not a press.
    const LONG_PRESS_MS = 550;
    const LONG_PRESS_SLOP_PX = 10;
    let lpTimer = null, lpStart = null;
    function lpCancel() { if (lpTimer) { clearTimeout(lpTimer); lpTimer = null; } }
    function lpArm(clientX, clientY) {
      lpStart = { x: clientX, y: clientY };
      lpCancel();
      lpTimer = setTimeout(() => {
        const rect = wrap.getBoundingClientRect();
        const ll = px2ll(lpStart.x - rect.left, lpStart.y - rect.top);
        if (navigator.vibrate) { try { navigator.vibrate(15); } catch (_) {} }
        openPlaceEditor(ll.lat, ll.lng);
        lpTimer = null;
      }, LONG_PRESS_MS);
    }
    function lpMaybeCancel(clientX, clientY) {
      if (!lpStart) return;
      if (Math.abs(clientX - lpStart.x) > LONG_PRESS_SLOP_PX ||
          Math.abs(clientY - lpStart.y) > LONG_PRESS_SLOP_PX) lpCancel();
    }

    // ── Pan (one finger) and pinch-zoom (two) ────────────────────
    //
    // Both are implemented here rather than left to the browser, and that
    // is deliberate: the viewport meta sets user-scalable=no and #map-wrap
    // sets touch-action:none, because a browser pinch would scale the
    // whole app shell — buttons, text, and this canvas as a stretched
    // bitmap — instead of zooming the map. Neither should be relaxed.
    let t0 = null;
    let pinch = null;   // { dist, zoom, ax, ay } while two fingers are down

    const touchDist = (a, b) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);

    // Re-base the one-finger pan origin. Needed whenever the finger count
    // changes: without it, lifting one finger from a pinch makes the map
    // leap, because the pan handler would carry on from coordinates that
    // belong to a gesture that has already ended.
    function rebasePan(touch) {
      t0 = { x: touch.clientX, y: touch.clientY, lat: S.mLat, lng: S.mLng };
    }

    function beginPinch(e) {
      const rect = wrap.getBoundingClientRect();
      const [a, b] = [e.touches[0], e.touches[1]];
      pinch = {
        dist: Math.max(1, touchDist(a, b)),
        zoom: S.mZoom,
        ax: (a.clientX + b.clientX) / 2 - rect.left,
        ay: (a.clientY + b.clientY) / 2 - rect.top
      };
      S.pinching = true;   // suppresses tile fetches until the gesture ends
    }

    function endPinch() {
      if (!pinch) return;
      pinch = null;
      S.pinching = false;
      // Now — and only now — fetch whatever level we landed on.
      drawMap();
    }

    wrap.addEventListener('touchstart', (e) => {
      // Don't hijack taps on interactive children (zoom buttons, pins).
      // Calling preventDefault on touchstart would cancel the synthesized
      // click event, so we leave those alone entirely.
      // The member balloon is a control too: a touch on it must neither pan
      // the map nor dismiss it. Any other touch on the map closes it.
      if (e.target.closest('[data-action], #map-pop')) { t0 = null; lpCancel(); return; }
      hidePop();
      if (e.touches.length === 1) {
        rebasePan(e.touches[0]);
        lpArm(e.touches[0].clientX, e.touches[0].clientY);
      } else if (e.touches.length === 2) {
        // A second finger is never a long press.
        lpCancel();
        beginPinch(e);
      } else {
        lpCancel();
      }
      // #map-wrap has touch-action: none, so the browser already
      // suppresses scroll/zoom; no preventDefault needed here.
    }, { passive: true });

    wrap.addEventListener('touchmove', (e) => {
      if (pinch && e.touches.length >= 2) {
        const d = Math.max(1, touchDist(e.touches[0], e.touches[1]));
        // Distance ratio → zoom levels: each doubling is one level.
        zoomAbout(pinch.zoom + Math.log2(d / pinch.dist), pinch.ax, pinch.ay);
        scheduleDraw();
        e.preventDefault();
        return;
      }
      if (!t0 || e.touches.length !== 1) { lpCancel(); return; }
      lpMaybeCancel(e.touches[0].clientX, e.touches[0].clientY);
      const c = panFrom(t0.lat, t0.lng, e.touches[0].clientX - t0.x, e.touches[0].clientY - t0.y);
      S.mLat = c.lat;
      S.mLng = c.lng;
      scheduleDraw();
      e.preventDefault();
    }, { passive: false });

    wrap.addEventListener('touchend', (e) => {
      lpCancel();
      if (pinch && e.touches.length < 2) {
        endPinch();
        // One finger still down → hand back to panning, from where that
        // finger actually is.
        if (e.touches.length === 1) rebasePan(e.touches[0]);
        else t0 = null;
      }
    });
    wrap.addEventListener('touchcancel', () => { lpCancel(); endPinch(); t0 = null; });

    // Desktop parity. The map had no scroll-to-zoom at all before; it is
    // a few lines once the fractional path exists, and it anchors on the
    // cursor for the same reason the pinch anchors between the fingers.
    wrap.addEventListener('wheel', (e) => {
      if (e.target.closest('[data-action]')) return;
      e.preventDefault();
      const rect = wrap.getBoundingClientRect();
      // deltaMode 1 is lines, 2 is pages; normalise both to something
      // near a pixel count so a trackpad and a mouse wheel feel alike.
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 100 : 1;
      const step = Math.max(-1, Math.min(1, (-e.deltaY * unit) / 300));
      zoomAbout(S.mZoom + step, e.clientX - rect.left, e.clientY - rect.top);
      scheduleDraw();
    }, { passive: false });

    wrap.addEventListener('mousedown', (e) => {
      if (e.target.closest('[data-action], #map-pop')) return;
      hidePop();
      S.dragging = true;
      S.dragStart = { x: e.clientX, y: e.clientY };
      S.viewStart = { lat: S.mLat, lng: S.mLng };
      lpArm(e.clientX, e.clientY);
    });
    window.addEventListener('mousemove', (e) => {
      lpMaybeCancel(e.clientX, e.clientY);
      if (!S.dragging) return;
      const c = panFrom(S.viewStart.lat, S.viewStart.lng, e.clientX - S.dragStart.x, e.clientY - S.dragStart.y);
      S.mLat = c.lat;
      S.mLng = c.lng;
      scheduleDraw();
    });
    window.addEventListener('mouseup', () => { S.dragging = false; lpCancel(); });

    // The map box, not the window: the box also changes size without the
    // window doing so (the desktop sidebar, the keyboard inset), and the
    // cached size above must follow it. Drawn synchronously here — observer
    // callbacks run before paint, so this avoids a blank frame.
    const onMapResize = () => {
      _mapW = wrap.clientWidth;
      _mapH = wrap.clientHeight;
      canvas.width = _mapW;
      canvas.height = _mapH;
      drawMap();
    };
    if (window.ResizeObserver) new ResizeObserver(onMapResize).observe(wrap);
    else window.addEventListener('resize', onMapResize);
    drawMap();
  }

  /**
   * Stand in for a missing tile with the matching quadrant of an ancestor
   * we already hold, scaled up.
   *
   * Without this, crossing a zoom level mid-pinch paints beige until the
   * gesture settles and the new level is fetched — the map appears to
   * blink out exactly while you are looking at it. A blown-up parent is
   * blurry for a few hundred milliseconds and continuous, which is the
   * trade every slippy map makes.
   *
   * Only ever reads the cache; never triggers a fetch. That matters
   * during a pinch, when fetching is deliberately suspended.
   */
  function drawFromParent(ctx, z, tx, ty, px, py, pw, ph) {
    // Two levels is enough to cover a pinch through one boundary, and
    // bounds how blurry the stand-in is allowed to get.
    for (let up = 1; up <= 2; up++) {
      const pz = z - up;
      if (pz < MIN_ZOOM) return false;
      const f = 1 << up;                       // 2 or 4
      const ptx = Math.floor(tx / f), pty = Math.floor(ty / f);
      const t = S.tiles[pz + '/' + ptx + '/' + pty];
      if (!t || t === 'loading' || t === 'err') continue;
      // Which sub-square of the ancestor covers this tile.
      const sub = TILE_SIZE / f;
      const sxp = (tx - ptx * f) * sub;
      const syp = (ty - pty * f) * sub;
      ctx.drawImage(t, sxp, syp, sub, sub, px, py, pw, ph);
      return true;
    }
    return false;
  }

  function drawMap() {
    const canvas = $('map-canvas');
    if (!canvas || !S.mapCtx) return;
    const ctx = S.mapCtx;
    const W = canvas.width, H = canvas.height;

    // S.mZoom is FRACTIONAL (pinch), but OSM tiles only exist at whole
    // zoom levels. So the two are separated: tileZ is what we fetch,
    // S.mZoom is what we draw at, and each tile is scaled by the
    // difference. Without this a pinch could only jump a whole level at a
    // time, which reads as broken rather than as zooming.
    //
    // Everything else — ll2px, px2ll, metresToPx — was already written in
    // terms of Math.pow(2, S.mZoom) and needs no change to work
    // fractionally. Only this loop assumed an integer.
    const tileZ = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, Math.round(S.mZoom)));
    const scale = Math.pow(2, S.mZoom - tileZ);
    const TS = TILE_SIZE * scale;

    const n = Math.pow(2, tileZ);
    const cx = (S.mLng + 180) / 360 * n;
    const cy = (1 - Math.log(Math.tan(S.mLat * Math.PI / 180) + 1 / Math.cos(S.mLat * Math.PI / 180)) / Math.PI) / 2 * n;
    ctx.clearRect(0, 0, W, H);

    const sx = Math.floor(cx - W / 2 / TS);
    const sy = Math.floor(cy - H / 2 / TS);
    const ex = Math.ceil(cx + W / 2 / TS);
    const ey = Math.ceil(cy + H / 2 / TS);

    for (let tx = sx; tx <= ex; tx++) {
      for (let ty = sy; ty <= ey; ty++) {
        // Ceil the destination size so neighbouring tiles overlap by a
        // sub-pixel instead of leaving hairline seams at fractional scale.
        const px = Math.round((tx - cx) * TS + W / 2);
        const py = Math.round((ty - cy) * TS + H / 2);
        const pw = Math.ceil(TS) + 1, ph = Math.ceil(TS) + 1;
        const k = tileZ + '/' + tx + '/' + ty;
        const tile = S.tiles[k];
        const have = tile && tile !== 'loading' && tile !== 'err';

        // WHAT TO PAINT and WHAT TO FETCH are decided separately, and must
        // stay that way. Folding the fetch into the "nothing to paint"
        // branch means a tile covered by a blown-up ancestor is never
        // requested — the map looks fine, permanently blurry, and never
        // sharpens, because the fallback is doing its job too well.
        if (have) {
          ctx.drawImage(tile, px, py, pw, ph);
        } else if (!drawFromParent(ctx, tileZ, tx, ty, px, py, pw, ph)) {
          ctx.fillStyle = '#e8e0d0';
          ctx.fillRect(px, py, pw, ph);
        }

        // Don't start fetches MID-GESTURE. A pinch crosses zoom levels in
        // a few hundred milliseconds, and requesting every level it passes
        // through would be asking tile.openstreetmap.org for tiles nobody
        // ever sees — against the "only for the viewport being drawn" line
        // in the usage policy (see NOTICE.md), and slower besides. Scaled
        // copies of what we already hold carry the gesture; the real tiles
        // are fetched once it settles.
        if (!tile && !S.pinching) {
          S.tiles[k] = 'loading';
          const img = new Image();
          img.crossOrigin = 'anonymous';
          const ttx = ((tx % n) + n) % n;
          // Canonical host, no a/b/c rotation. The OSM Tile Usage Policy
          // says to use exactly tile.openstreetmap.org and that other
          // subdomains "may be slower or withdrawn without notice" — the
          // rotation was an HTTP/1.1 trick for connection parallelism that
          // HTTP/2 multiplexing makes unnecessary anyway, and the policy
          // recommends HTTP/2.
          img.src = 'https://tile.openstreetmap.org/' + tileZ + '/' + ttx + '/' + ty + '.png';
          ((key, i) => {
            // A screen of ~20 tiles lands in a burst: one redraw per frame,
            // not one per tile.
            i.onload = () => { S.tiles[key] = i; scheduleDraw(); };
            i.onerror = () => { S.tiles[key] = 'err'; };
          })(k, img);
        }
      }
    }
    // The cache is keyed zoom/x/y, so a tile is never in the wrong place
    // and never needs flushing on a zoom change — this eviction is purely
    // a memory bound. (Zoom handlers used to flush the whole cache, which
    // made zooming out and back in re-request everything and, with a
    // pinch, would have done so many times a second.)
    const keys = Object.keys(S.tiles);
    if (keys.length > 200) keys.slice(0, 60).forEach(k => delete S.tiles[k]);
    drawPlaceCircles(ctx);
    drawTrail(ctx);
    drawMotionTails(ctx);
    renderPins();
  }

  // A gap longer than this between consecutive breadcrumbs means the
  // person stopped somewhere and later set off again — i.e. a new trip.
  // (Breadcrumbs are distance-gated, so a stationary phone emits none and
  // the time gap grows.)
  const TRIP_GAP_MS = 10 * 60 * 1000;
  // There is deliberately no second, stillness-based way to end a trip.
  //
  // 4.8.5 added one — a device that had not left a 120 m ball in 15 minutes
  // was called parked and its points dropped — because a doze-cycling phone
  // is never SILENT, so the gap above never opened and a stationary afternoon
  // arrived as one continuous "trip". The stillness gate in
  // LocationUpdateReceiver now stops those points being written at all, so
  // there is nothing left here to split.
  //
  // Removed rather than kept as insurance, because it cannot tell a parked
  // phone from a tight loop: laps of a small bike track or a short circuit
  // inside a 120 m ball read as parked and get cut. This family rides bike
  // tracks. Two filters of exactly this shape have already deleted real
  // trips, and this one is no longer earning its risk.
  // Distinct, map-legible colours cycled per trip. 12 hues so a busy day
  // of many trips gets its own colour far longer before any repeat; all
  // kept clear of the place-circle green and the blue radius preview.
  const TRAIL_COLORS = ['#3a6f9a', '#c0504d', '#4e9a4e', '#d08a2c', '#7a4a9a', '#2c8c8c',
    '#b5563f', '#3f7d5a', '#8c4a7a', '#5a7a2c', '#2c6f8c', '#9a7a3a'];
  const ARROW_SPACING_PX = 55;   // draw a direction arrow ~every this many px

  // Split the (oldest → newest) breadcrumb list into trips on time gaps.
  function segmentTrips(pts) {
    const trips = [];
    let cur = null;
    for (const p of pts) {
      const t = new Date(p.recorded_at).getTime();
      if (!cur || (cur._lastT != null && t - cur._lastT > TRIP_GAP_MS)) {
        cur = []; cur._lastT = null; trips.push(cur);
      }
      cur.push(p);
      cur._lastT = t;
    }
    return trips;
  }

  // One definition of "a trip worth showing", used by the map, the trail pill
  // and the History timeline — they disagreed before this existed, so the map
  // drew jitter clusters the timeline correctly hid and the pill could report
  // more trips than the list contained. TRIP_MIN_M and
  // isRealTrip live with the rest of the timeline constants further down.
  //
  // Memoised on the trail's identity because drawMap calls this on every pan
  // and zoom frame, and segmentTrips + tripStats is O(points).
  // Keyed on the ARRAY ITSELF. It used to be keyed on a string built from
  // length + first and last timestamp, and that string cannot tell two
  // DIFFERENT fetches apart — which matters because they do not select the
  // same columns. loadTrail asks for 'lat,lng,recorded_at'; loadTimeline asks
  // for 'lat,lng,speed,recorded_at'. For a member whose day sits inside the
  // 24 h trail window, both arrays have the same length and the same
  // endpoints, so the key collided and whichever loaded first won.
  //
  // Tapping a member before opening History therefore served the timeline a
  // speed-less cache: every "top N km/h" disappeared and modes silently
  // downgraded, because tripStats falls back to distance/time when no point
  // carries a speed. A 2.5 km Drive became a Ride (5.95 m/s), a 2.0 km Ride
  // became a Walk (1.67 m/s). Same distances, different verdicts, decided by
  // which tab you opened first — which is exactly the kind of bug that makes
  // someone distrust every number on the screen.
  //
  // An array identity cannot collide. Length and last timestamp are still
  // checked because the realtime subscription PUSHES onto S.trail in place,
  // so the same array grows; and the places signature because isRealTrip
  // reads S.places, and a trail computed before loadPlaces returned would
  // otherwise stay cached against an empty list.
  //
  // `stops` (4.12.1) are the member's finished stays at saved places, from
  // staysFrom: the map passes the 24h trail's, History the day's. Without
  // them nothing is split at a stop, which is what a single trip drawn on its
  // own wants.
  const _tripsMemo = new WeakMap();
  function tripsFrom(pts, stops) {
    if (!pts || !pts.length) return [];
    const sig = placesSignature();
    const len = pts.length;
    const lastAt = pts[len - 1].recorded_at;
    const hit = _tripsMemo.get(pts);
    if (hit && hit.sig === sig && hit.len === len && hit.lastAt === lastAt
        && hit.stops === stops) return hit.trips;
    const trips = segmentTrips(pts).flatMap(t => splitAtStops(t, stops))
      .flatMap(splitWalkLegs).map(tripStats).filter(isRealTrip);
    _tripsMemo.set(pts, { sig, len, lastAt, stops, trips });
    return trips;
  }

  // A stop at a saved place ends one trip and starts the next (4.12.1).
  //
  // Nothing is written while someone is inside a place, so a stop there is a
  // silence, and one shorter than TRIP_GAP_MS left a single trip running
  // through it. A school drop-off read "Drive 08:00–08:30" in History, with
  // the school, 08:10 to 08:15, listed after the drive it happened in (owner
  // report 2026-11-02). The family's own arrived/left pair is the best
  // evidence of a stop there is, so that is where it is cut.
  //
  // Only a stop that lies wholly inside the trip: a departure filed a minute
  // after the first breadcrumb (Play Services is often that late) is not a
  // stop in the middle of anything. A fix taken during the stop goes to the
  // nearer end, which is where a late exit's first fixes belong.
  //
  // Like splitWalkLegs, it labels and never hides: both sides must be real
  // trips on their own or the trip stays whole. Unlike it, the pieces share
  // no point, because what lies between them is the stay.
  function splitAtStops(trip, stops) {
    if (!stops || !stops.length || trip.length < 4) return [trip];
    const at = (p) => new Date(p.recorded_at).getTime();
    const t0 = at(trip[0]), t1 = at(trip[trip.length - 1]);
    for (const s of stops) {
      if (!(s.startMs > t0 && s.endMs < t1)) continue;
      const before = [], after = [];
      for (const p of trip) {
        const t = at(p);
        if (t <= s.startMs || (t < s.endMs && t - s.startMs < s.endMs - t)) before.push(p);
        else after.push(p);
      }
      if (!isRealTrip(tripStats(before)) || !isRealTrip(tripStats(after))) continue;
      return [...splitAtStops(before, stops), ...splitAtStops(after, stops)];
    }
    return [trip];
  }

  function drawArrowhead(ctx, x0, y0, x1, y1, color) {
    const ang = Math.atan2(y1 - y0, x1 - x0);
    const s = 7;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x1 - s * Math.cos(ang - Math.PI / 6), y1 - s * Math.sin(ang - Math.PI / 6));
    ctx.lineTo(x1 - s * Math.cos(ang + Math.PI / 6), y1 - s * Math.sin(ang + Math.PI / 6));
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();
  }

  // The 24h breadcrumb path for S.trailMemberId. Each trip is drawn in its
  // own colour with direction arrows along the way, a hollow ring at the
  // start and a filled dot at the end — so multiple trips and the travel
  // direction are easy to tell apart.
  function drawTrail(ctx) {
    const pts = S.trail;
    if (!pts || pts.length < 2) return;
    // The same filtered list the timeline shows. Sub-threshold clusters now
    // vanish from the map too, which is the point: a day spent at home should
    // render as an empty map, not as a scribble the list refuses to explain.
    const trips = tripsFrom(pts, S.trailStops);
    if (!trips.length) return;
    ctx.save();
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    trips.forEach((t, ti) => {
      const trip = t.pts;
      if (!trip || trip.length < 1) return;
      const color = TRAIL_COLORS[ti % TRAIL_COLORS.length];
      const px = trip.map(p => ll2px(p.lat, p.lng));

      if (px.length >= 2) {
        // Path line.
        ctx.lineWidth = 3.5;
        ctx.strokeStyle = color;
        ctx.globalAlpha = 0.85;
        ctx.beginPath();
        ctx.moveTo(px[0].x, px[0].y);
        for (let i = 1; i < px.length; i++) ctx.lineTo(px[i].x, px[i].y);
        ctx.stroke();

        // Direction arrows, spaced by drawn pixel distance.
        ctx.globalAlpha = 1;
        let acc = 0;
        for (let i = 1; i < px.length; i++) {
          const dx = px[i].x - px[i - 1].x, dy = px[i].y - px[i - 1].y;
          acc += Math.hypot(dx, dy);
          if (acc >= ARROW_SPACING_PX) {
            drawArrowhead(ctx, px[i - 1].x, px[i - 1].y, px[i].x, px[i].y, color);
            acc = 0;
          }
        }
      }

      // Start ring (hollow) and end dot (filled).
      ctx.globalAlpha = 1;
      const a = px[0], b = px[px.length - 1];
      ctx.beginPath();
      ctx.arc(a.x, a.y, 5, 0, Math.PI * 2);
      ctx.fillStyle = '#fff'; ctx.fill();
      ctx.lineWidth = 2.5; ctx.strokeStyle = color; ctx.stroke();
      ctx.beginPath();
      ctx.arc(b.x, b.y, 4.5, 0, Math.PI * 2);
      ctx.fillStyle = color; ctx.fill();
    });

    ctx.restore();
  }

  // metres → pixels at the current map latitude / zoom.
  // Uses the standard Web Mercator resolution formula.
  function metresPerPixel() {
    return (156543.03392 * Math.cos(S.mLat * Math.PI / 180)) / Math.pow(2, S.mZoom);
  }

  function drawPlaceCircles(ctx) {
    if (!S.places && !S.placePicker) return;
    const mpp = metresPerPixel();
    if (!isFinite(mpp) || mpp <= 0) return;

    // Saved places.
    for (const p of (S.places || [])) {
      const pos = ll2px(p.lat, p.lng);
      const r = p.radius_m / mpp;
      ctx.beginPath();
      ctx.arc(pos.x, pos.y, r, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(120, 160, 100, 0.18)';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = 'rgba(90, 130, 70, 0.75)';
      ctx.stroke();
    }

    // Editor preview circle (blue) so the user sees the radius they're dragging.
    if (S.placePicker) {
      const pos = ll2px(S.placePicker.lat, S.placePicker.lng);
      const r = (S.placeRadius || 100) / mpp;
      ctx.beginPath();
      ctx.arc(pos.x, pos.y, r, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(58, 111, 154, 0.15)';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 4]);
      ctx.strokeStyle = 'rgba(58, 111, 154, 0.9)';
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }

  // The +/- buttons still step WHOLE levels — rounding first so that
  // pressing "+" after a pinch that left us at 14.3 goes to 15, not 15.3.
  function mapZoom(d) {
    setZoom(Math.round(S.mZoom) + d);
    drawMap();
  }

  const clampZoom = (z) => Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, z));

  function setZoom(z) { S.mZoom = clampZoom(z); }

  /**
   * Zoom while keeping one screen point over the same piece of ground.
   *
   * The buttons zoom about the centre, which is fine because the centre
   * doesn't move. A pinch or a wheel must instead keep whatever is under
   * the fingers (or the cursor) exactly where it is — otherwise the map
   * slides out from under you as you zoom, which feels broken even though
   * the zoom itself is correct.
   *
   * Done with the existing projection helpers rather than new maths: read
   * the lat/lng under the anchor before, change the zoom, then shift the
   * centre by however far that same lat/lng has moved.
   */
  function zoomAbout(z, ax, ay) {
    const before = px2ll(ax, ay);
    setZoom(z);
    const after = px2ll(ax, ay);
    S.mLat += before.lat - after.lat;
    S.mLng += before.lng - after.lng;
  }

  function mapCenter() {
    const me = S.members.find(m => m.id === S.myId);
    if (me && me.lat) {
      S.mLat = me.lat;
      S.mLng = me.lng;
      S.mZoom = 15;
      drawMap();
    }
  }

  function renderPins() {
    const host = $('map-pins');
    if (!host) return;
    // Built off-document and inserted once: one DOM mutation per redraw,
    // instead of one per pin.
    const frag = document.createDocumentFragment();

    // Place icons render *under* member pins (appended first).
    for (const p of (S.places || [])) {
      const pos = ll2px(p.lat, p.lng);
      frag.appendChild(el('div', {
        class: 'map-place',
        style: 'left:' + pos.x + 'px;top:' + pos.y + 'px',
        dataset: { action: 'place-click', id: p.id },
        text: p.icon
      }));
    }

    // A paused member's live position is hidden from the map — the family
    // sees "Location paused" in their row instead of a frozen pin.
    for (const m of S.members.filter(x => x.lat != null && x.lng != null && !isPausedRow(x))) {
      const pos = ll2px(m.lat, m.lng);
      const cls = 'map-pin' +
        (m.id === S.myId ? ' me' : '') +
        (m.sos ? ' sos' : '');
      // Driving, riding or walking (4.13.0): a badge, grey once their phone
      // has gone quiet. Still means no badge, so a quiet map stays quiet.
      const mo = motionOf(m);
      const words = mo ? (MOTION_WORDS[mo.mode] || MOTION_WORDS.walk) : null;
      const pin = el('div', {
        class: cls,
        style: 'left:' + pos.x + 'px;top:' + pos.y + 'px',
        dataset: { action: 'pin-click', id: m.id },
        'aria-label': m.name + (words ? ', ' + (mo.stale ? 'was ' : '') + words[1].toLowerCase() : ''),
        text: m.avatar
      });
      if (words) {
        pin.appendChild(el('span', { class: 'pin-move' + (mo.stale ? ' quiet' : ''), 'aria-hidden': 'true', text: words[0] }));
      }
      frag.appendChild(pin);
    }
    clear(host);
    host.appendChild(frag);
    placePop();
  }

  // The map balloon, for a member or (since 4.12.0) a place. It was built to
  // be glanced at — pointer-events:none, placed once at tap time, hidden after
  // 3 s by a timer nobody cleared — and that was fine while it held nothing
  // to tap. It now carries "Add place here" and "Edit place", so it has to
  // behave like a control:
  //  - ONE timer, cleared on every open. The old one was never cleared, so
  //    tapping a second member within 3 s let the first timer hide the second
  //    balloon early.
  //  - re-anchored on every renderPins, so a realtime move or a zoom-button
  //    press doesn't leave it pointing at empty map;
  //  - dismissed by any touch on the map itself (initMap's handlers).
  const POP_MS = 6000;
  let _popTimer = null;

  function hidePop() {
    if (_popTimer) { clearTimeout(_popTimer); _popTimer = null; }
    S.popMemberId = null;
    S.popPlaceId = null;
    const pop = $('map-pop');
    if (pop) pop.style.display = 'none';
  }

  function placePop() {
    if (!S.popMemberId && !S.popPlaceId) return;
    const pop = $('map-pop');
    let at = null;
    if (S.popPlaceId) {
      // Deleted, here or on another phone, means its icon is no longer drawn.
      at = (S.places || []).find(x => x.id === S.popPlaceId);
    } else {
      const m = S.members.find(x => x.id === S.popMemberId);
      // Gone, paused or position-less means the pin itself is no longer drawn.
      if (m && m.lat != null && m.lng != null && !isPausedRow(m)) at = m;
    }
    if (!pop || !at) { hidePop(); return; }
    const pos = ll2px(at.lat, at.lng);
    pop.style.left = pos.x + 'px';
    pop.style.top = pos.y + 'px';
  }

  function showPop(pop) {
    pop.style.display = 'block';
    placePop();
    if (_popTimer) clearTimeout(_popTimer);
    _popTimer = setTimeout(hidePop, POP_MS);
  }

  function pinClick(id) {
    const m = S.members.find(x => x.id === id);
    if (!m) return;
    const pop = $('map-pop');
    if (!pop) return;
    clear(pop);
    const me = m.id === S.myId;
    const label = m.avatar + ' ' + m.name + (me ? ' (You)' : '');
    const paused = isPausedRow(m);
    pop.appendChild(el('strong', { text: label }));
    pop.appendChild(el('div', { class: 'pp-s', text: m.sos ? '🆘 SOS ACTIVE'
      : paused ? ('⏸ Location paused' + (m.paused_until ? ' · resumes ' + pauseClock(m.paused_until) : ''))
      : (m.status || '') }));
    if (!paused) {
      const mo = motionOf(m);
      if (mo) pop.appendChild(el('div', { class: 'pp-s', text: motionText(m, mo) }));
      pop.appendChild(el('div', { class: 'pp-s',
        text: '🔋 ' + m.battery + '%' + (m.last_seen ? ' · ' + timeAgo(m.last_seen) : '') }));
    }
    // Not during an SOS: that balloon stays about the emergency.
    if (!paused && !m.sos) {
      pop.appendChild(el('button', {
        class: 'pp-act',
        type: 'button',
        'aria-label': 'Add a place at ' + (me ? 'your' : m.name + '’s') + ' location',
        dataset: { action: 'add-place-for-member', id: m.id },
        html: iconSvg('map-pin-plus', 16) + '<span>Add place here</span>'
      }));
    }
    S.popMemberId = m.id;
    S.popPlaceId = null;
    showPop(pop);
    loadTrail(id);
  }

  // A place's balloon: its name and the size of its alert area, as the
  // Places tab shows them, and Edit place, the counterpart of a member's
  // Add place here. Tapping a place icon used to recentre the map on it,
  // which the Places tab still does.
  function placeClick(id) {
    const p = (S.places || []).find(x => x.id === id);
    const pop = $('map-pop');
    if (!p || !pop) return;
    clear(pop);
    pop.appendChild(el('strong', { text: p.icon + ' ' + p.name }));
    pop.appendChild(el('div', { class: 'pp-s',
      text: (S.insidePlaces.has(p.id) ? 'You are here · ' : '') + p.radius_m + 'm radius' }));
    pop.appendChild(el('button', {
      class: 'pp-act',
      type: 'button',
      'aria-label': 'Edit ' + p.name,
      dataset: { action: 'edit-place', id: p.id },
      html: iconSvg('pencil', 16) + '<span>Edit place</span>'
    }));
    S.popPlaceId = p.id;
    S.popMemberId = null;
    showPop(pop);
  }

  // ── GPS & BATTERY ──────────────────────────────────────────────
  // One shared sink: every location source (web watchPosition OR native
  // Capacitor plugin) funnels through pushLocation so Supabase update,
  // local state mutation, map redraw, and geofence transition detection
  // all stay in one place.
  let _gpsFirst = true;

  // Tracking profiles. distanceFilter feeds the BG-geolocation watcher
  // (metres of movement before it samples GPS — the main battery lever);
  // writeMs throttles the keep_members lat/lng push so we're not waking
  // the radio on every fix. Breadcrumb writes are distance-gated below.
  const TRACK_PROFILES = {
    live:     { distanceFilter: 5,   writeMs: 8000   },
    balanced: { distanceFilter: 15,  writeMs: 30000  },
    saver:    { distanceFilter: 60,  writeMs: 120000 }
  };
  // 'auto' samples GPS at a fixed, track-friendly granularity. When you
  // stop moving the OS stops emitting fixes anyway (that's what
  // distanceFilter means), so battery is fine without cranking it up —
  // and keeping it constant means we never tear down/re-arm the watcher
  // mid-walk. Auto only adapts the live-pin push cadence (cheap, JS-side).
  const AUTO_DISTANCE_FILTER = 12;
  const AUTO_WRITE_MOVING = 10000;
  const AUTO_WRITE_STILL  = 60000;

  // Breadcrumbs are DISTANCE-gated, not time-gated: a point roughly every
  // TRAIL_STEP_M of travel gives a detailed track while moving and writes
  // nothing while still. (The old time throttle capped a 30-min walk at a
  // handful of points.) TRAIL_MIN_MS stops GPS jitter / fast driving from
  // flooding; TRAIL_IDLE_MS still logs the occasional point on a slow drift.
  const TRAIL_STEP_M  = 25;
  const TRAIL_MIN_MS  = 8000;
  const TRAIL_IDLE_MS = 5 * 60 * 1000;
  // The idle clause exists to catch a genuinely slow mover, so it needs a
  // displacement — not merely "> 0". At "> 0" a stationary PWA outside a
  // place wrote a jitter crumb every 5 minutes, which is SHORTER than
  // TRIP_GAP_MS (10 min), so the silence that ends a trip could never open
  // and the day arrived at the timeline as one endless trip.
  //
  // _lastHistLat/_lastHistLng only advance when a breadcrumb is actually
  // written, so this compares against the last RECORDED point — the same
  // anchor shape the native path uses. Raising TRAIL_IDLE_MS above
  // TRIP_GAP_MS instead would have cost a slow real walk its points.
  // Matches LocationForegroundService.MOVING_DISP_M.
  const TRAIL_IDLE_MIN_M = 40;

  let _lastMemberWriteMs = 0;   // last keep_members lat/lng push
  let _lastHistWriteMs   = 0;   // last location_history breadcrumb (web path)
  let _lastFixLat = null, _lastFixLng = null;
  let _lastHistLat = null, _lastHistLng = null;  // last breadcrumb position
  let _autoMoving = false;      // current auto-mode movement state

  // The profile in effect right now. For 'auto', distanceFilter is fixed
  // and only the live-pin write cadence adapts to movement.
  function currentProfile() {
    if (S.trackingMode === 'auto') {
      return {
        distanceFilter: AUTO_DISTANCE_FILTER,
        writeMs: _autoMoving ? AUTO_WRITE_MOVING : AUTO_WRITE_STILL
      };
    }
    return TRACK_PROFILES[S.trackingMode] || TRACK_PROFILES.balanced;
  }

  let _lastMovementMs = 0;

  // 'auto' mode only: decide whether the user is moving. Prefers the OS's
  // reported speed (reliable for a steady walk); falls back to per-fix
  // displacement. Only the live-pin cadence depends on this now, so there
  // is no watcher re-arm here — that removes the mid-walk thrash where a
  // walk kept decaying back to the low-power profile. 3-minute hysteresis
  // before we call it "still" so a pause at a crossing doesn't flip us.
  function evaluateAutoMovement(speed, movedM, now) {
    if (S.trackingMode !== 'auto') return;
    const STILL_AFTER_MS = 3 * 60 * 1000;
    let isMovingNow;
    if (typeof speed === 'number' && speed >= 0) {
      isMovingNow = speed > 0.6;          // > ~2 km/h
    } else if (movedM != null) {
      isMovingNow = movedM >= 10;
    } else {
      isMovingNow = false;
    }
    if (isMovingNow) {
      _lastMovementMs = now;
      _autoMoving = true;
    } else if (_lastMovementMs && now - _lastMovementMs > STILL_AFTER_MS) {
      _autoMoving = false;
    }
  }

  // Apply a tracking mode: persist it (per-device), refresh the UI, and
  // re-arm the watcher so the new distanceFilter takes effect.
  async function applyTrackingMode(mode) {
    if (mode !== 'auto' && !TRACK_PROFILES[mode]) return;
    S.trackingMode = mode;
    _autoMoving = false; _lastMovementMs = 0;
    try {
      const Prefs = window.Capacitor?.Plugins?.Preferences;
      if (Prefs) await Prefs.set({ key: 'trackingMode', value: mode });
      else localStorage.setItem('roamkeep_trackingMode', mode);
    } catch (_) {}
    updateTrackingModeUI();
    if (isNative()) restartGPS();
  }

  // Read the saved mode on launch (defaults to 'auto'). Called before
  // startGPS so the first watcher is armed with the right distanceFilter.
  async function loadTrackingMode() {
    let mode = 'auto';
    try {
      const Prefs = window.Capacitor?.Plugins?.Preferences;
      if (Prefs) {
        const { value } = await Prefs.get({ key: 'trackingMode' });
        if (value) mode = value;
      } else {
        const v = localStorage.getItem('roamkeep_trackingMode');
        if (v) mode = v;
      }
    } catch (_) {}
    S.trackingMode = (mode === 'auto' || TRACK_PROFILES[mode]) ? mode : 'auto';
    updateTrackingModeUI();
  }

  const TRACK_DESCRIPTIONS = {
    auto:     'Tracks closely while you’re moving and eases off when you’re still: the best balance of detail and battery.',
    live:     'Most frequent, most detailed track. Highest battery use, so best for an active outing you want logged precisely.',
    balanced: 'Moderate detail and battery use. A sensible all-day default.',
    saver:    'Fewest updates, lightest on battery. The trail is coarser and your pin updates less often for others.'
  };

  function updateTrackingModeUI() {
    const host = $('track-modes');
    if (host) {
      for (const btn of host.querySelectorAll('[data-mode]')) {
        btn.classList.toggle('on', btn.dataset.mode === S.trackingMode);
      }
    }
    const desc = $('track-desc');
    if (desc) desc.textContent = TRACK_DESCRIPTIONS[S.trackingMode] || TRACK_DESCRIPTIONS.auto;
  }

  // Self-diagnosis readout so a device (especially a managed child device)
  // can report whether native breadcrumb logging is actually working —
  // armed? service running? is the OS-level receiver firing in the
  // background? — without needing adb. Renders into #diag-rows.
  // Diagnostics are collapsed by default; the flip switch expands them
  // and renders fresh telemetry on demand (no work while hidden).
  function toggleDiag(t) {
    const body = $('diag-body');
    if (!body) return;
    if (t.checked) {
      body.style.display = 'block';
      renderDiagnostics();
    } else {
      body.style.display = 'none';
    }
  }

  // Roamkeep's location permission in the words Android's settings use.
  // Below Android 10 there is no separate "all the time": fine covers it.
  function locationLevel(st) {
    if (!st.fineLocation) return st.approximateLocation ? 'Approximate only' : 'Off';
    return st.backgroundLocation ? 'All the time' : 'While using the app';
  }

  // What the readout shows, gathered once for the screen and for Share
  // journal alike, so the text someone sends is what they were looking at.
  async function collectDiagnostics() {
    const rows = [];

    let version = '—';
    try {
      const App = window.Capacitor?.Plugins?.App;
      if (App && App.getInfo) {
        const info = await App.getInfo();
        version = info.version + ' (' + info.build + ')';
      }
    } catch (_) {}
    rows.push(['App version', version, null]);

    if (!isNative()) {
      rows.push(['Platform', 'Web / PWA: native tracking n/a', null]);
    } else {
      rows.push(['Native breadcrumbs armed', S._nativeLocReady ? 'Yes' : 'No', !!S._nativeLocReady]);

      let st = null;
      const NG = nativeGeo();
      if (NG && NG.getReliabilityStatus) {
        try { st = await NG.getReliabilityStatus(); } catch (e) { console.warn('getReliabilityStatus', e); }
      }
      if (st) {
        rows.push(['Tracking service', st.serviceRunning ? 'Running' : 'Not running', !!st.serviceRunning]);
        // 4.13.2: the level, not just "all the time": a tester's phone read
        // "No" here while it had no location at all, and Approximate is a
        // third state with its own fix.
        rows.push(['Location access', locationLevel(st), !!(st.fineLocation && st.backgroundLocation)]);
        rows.push(['Battery unrestricted', st.ignoringBatteryOptimizations ? 'Yes' : 'No', !!st.ignoringBatteryOptimizations]);
        rows.push(['Notifications allowed', st.notifications ? 'Yes' : 'No', !!st.notifications]);
        rows.push(['Permissions kept (no auto-reset)', st.autoRevokeWhitelisted ? 'Yes' : 'No', !!st.autoRevokeWhitelisted]);
        // 4.13.0: what can wake GPS when a trip starts, and what the GPS
        // checks those signals asked for found. Older native builds report
        // neither, so the rows appear only when there is something to say.
        if (st.activityRecognition !== undefined) {
          rows.push(['Physical activity', st.activityRecognition ? 'Yes' : 'No', !!st.activityRecognition]);
          rows.push(['Motion sensor', st.motionSensor ? 'Yes' : 'Not on this phone', null]);
          rows.push(['GPS checks: moving / still / no fix',
            (st.checkMovingCount || 0) + ' / ' + (st.checkStillCount || 0) + ' / ' + (st.checkNoneCount || 0), null]);
        }
        rows.push(['Background fixes recorded', String(st.locationFireCount || 0), (st.locationFireCount || 0) > 0]);
        // A tick when points are flowing, but NEVER a cross. Zero written is
        // the correct answer for a phone that has not left a saved place, and
        // since 4.8.5 stopped drift escaping the radius it is the common one —
        // this row spent a whole quiet night reporting healthy behaviour as a
        // red failure. "Is the pipeline alive" is already answered by
        // "Background fixes recorded" above; zero here only means anything
        // read against the two rows below it.
        rows.push(['Breadcrumbs written', String(st.breadcrumbCount || 0),
          (st.breadcrumbCount || 0) > 0 ? true : null]);
        rows.push(['Suppressed (inside a place)', String(st.suppressedCount || 0), null]);
        // Neither good nor bad on its own, so no tick or cross. The useful
        // reading is the PAIR: this climbing while "Breadcrumbs written"
        // stays flat is a stationary phone behaving correctly. Both climbing
        // together on a real journey would mean the drift gate is eating
        // trail, and the journal's "max Nm from anchor" line says which.
        //
        // Split by reason, because the total says only that SOME gate
        // fired. "Still" and "drift" answer different questions and a fix
        // for one is the wrong fix for the other, so a single number could
        // never tell anyone whether the gates were working — which is
        // precisely what made them so hard to judge from a phone.
        rows.push(['Imprecise fixes ignored', String(st.rejectedCount || 0), null]);
        rows.push([' · judged stationary', String(st.rejStillCount || 0), null]);
        rows.push([' · too close to anchor', String(st.rejDriftCount || 0), null]);
        rows.push([' · unusable (>150 m)', String(st.rejUnusableCount || 0), null]);
        rows.push(['Last background fix',
          st.lastLocationFireMs ? timeAgo(new Date(st.lastLocationFireMs).toISOString()) : 'never',
          st.lastLocationFireMs > 0]);
      }
      rows.push(['Last foreground fix',
        S.lastFixMs ? timeAgo(new Date(S.lastFixMs).toISOString()) : 'never', null]);
    }

    // Black-box journal + process-death history (native only). The
    // journal is what the pipeline was doing while nobody watched —
    // doze transitions, service lifecycle, geofence fires — and the
    // exits are the OS's own record of every time our process died
    // and why. Together they made the doze-stall diagnosis possible
    // without adb.
    let entries = [], exits = [];
    const NG2 = isNative() ? nativeGeo() : null;
    if (NG2 && typeof NG2.getJournal === 'function') {
      try {
        const j = await NG2.getJournal();
        entries = (j && j.entries) || [];
        exits = (j && j.exits) || [];
      } catch (e) { console.warn('getJournal', e); }
    }
    return { rows, entries, exits };
  }

  async function renderDiagnostics() {
    const host = $('diag-rows');
    if (!host) return;
    const { rows, entries, exits } = await collectDiagnostics();
    clear(host);
    const share = $('diag-share');
    if (share) share.hidden = !entries.length;

    for (const [label, value, ok] of rows) {
      host.appendChild(el('div', { class: 'diag-row' }, [
        el('div', { class: 'diag-k', text: label }),
        el('div', {
          class: 'diag-v' + (ok === true ? ' ok' : ok === false ? ' bad' : ''),
          text: (ok === true ? '✓ ' : ok === false ? '✗ ' : '') + value
        })
      ]));
    }

    // The newest 40 on screen; Share journal sends all of it.
    const fmtT = (ms) => new Date(ms).toLocaleString([], {
      weekday: 'short', hour: '2-digit', minute: '2-digit'
    });
    if (entries.length) {
      host.appendChild(el('div', { class: 'diag-sub', text: '📓 Pipeline journal (newest first)' }));
      for (const e of entries.slice(-40).reverse()) {
        host.appendChild(el('div', { class: 'diag-log', text: fmtT(e.t) + ' · ' + e.e }));
      }
    }
    if (exits.length) {
      host.appendChild(el('div', { class: 'diag-sub', text: '💀 Process deaths (OS record)' }));
      for (const x of exits.slice(0, 10)) {
        host.appendChild(el('div', {
          class: 'diag-log',
          text: fmtT(x.t) + ' · ' + x.reason + (x.desc ? ': ' + x.desc : '')
        }));
      }
    }
  }

  /**
   * The readout as plain text, for Share journal (4.12.1). The phone keeps
   * 120 journal lines and the screen shows 40, so the evidence for a bug on
   * someone else's phone used to be screenshots taken the same evening, or
   * nothing. This is all of it, oldest first, with seconds and the UTC
   * offset so lines can be matched against the server's check-in times.
   */
  function diagnosticsText(d, now) {
    const off = -now.getTimezoneOffset();
    const pad = (n) => String(n).padStart(2, '0');
    const tz = 'UTC' + (off < 0 ? '-' : '+') + pad(Math.floor(Math.abs(off) / 60)) + ':' + pad(Math.abs(off) % 60);
    const fmt = (ms) => new Date(ms).toLocaleString([], {
      weekday: 'short', day: 'numeric', month: 'short',
      hour: '2-digit', minute: '2-digit', second: '2-digit'
    });
    const out = ['Roamkeep diagnostics, ' + fmt(now.getTime()) + ' (times are ' + tz + ')', ''];
    for (const [label, value] of d.rows) out.push(label + ': ' + value);
    out.push('', 'Journal, oldest first (' + d.entries.length + ' lines):');
    for (const e of d.entries) out.push(fmt(e.t) + ' · ' + e.e);
    if (d.exits.length) {
      out.push('', 'Process deaths (OS record):');
      for (const x of d.exits) out.push(fmt(x.t) + ' · ' + x.reason + (x.desc ? ': ' + x.desc : ''));
    }
    return out.join('\n') + '\n';
  }

  // Through the share sheet the person picks, which has Copy too, and to
  // nowhere else. Where nothing can share, it is copied, as an invite is.
  async function shareDiagnostics() {
    const text = diagnosticsText(await collectDiagnostics(), new Date());
    const r = await shareText('Roamkeep diagnostics', text);
    if (r === 'shared' || r === 'cancelled') return;
    if (await copyText(text)) toast('Journal copied. Paste it into a message', 'ok');
    else toast('Couldn’t share or copy the journal', 'err');
  }

  // `whenMs` is the epoch-ms timestamp the OS stamped on the location
  // sample (Capacitor BG plugin: location.time; web watchPosition:
  // pos.timestamp). We pass it through so that when the WebView is
  // resumed after a background suspension and the plugin drains its
  // buffered samples in rapid succession, each geofence check-in is
  // written with the time the user actually crossed the boundary,
  // not the (near-identical) time the inserts ran on resume.
  function pushLocation(lat, lng, whenMs, speed, acc) {
    if (typeof lat !== 'number' || typeof lng !== 'number') return;
    // Belt-and-braces: if a foreground watch fires while we're paused
    // (e.g. it was armed before the pause), write nothing. No pin push,
    // no breadcrumb, no geofence transition — the pause means dark.
    if (isPausedRow(myMember())) return;
    // 4.11.1: the same while sharing is stopped because the tracking
    // notification cannot be shown (see applyDisclosureState).
    if (S._sharingStopped) return;
    const when = (typeof whenMs === 'number' && whenMs > 0) ? whenMs : Date.now();
    const whenIso = new Date(when).toISOString();
    const now = Date.now();
    // Stamp the wall-clock time we processed this fix. The resume
    // health check + the "Live" / "Stale" header badge both key off
    // this — together they answer "is the watcher still alive?"
    // without the user having to force-quit to find out.
    S.lastFixMs = now;
    refreshLiveBadge();

    // Movement signal for 'auto' mode (adapts the live-pin cadence only).
    const movedM = (_lastFixLat != null) ? distanceM(_lastFixLat, _lastFixLng, lat, lng) : null;
    evaluateAutoMovement(speed, movedM, now);

    const prof = currentProfile();

    // Local state always updates so the user's own pin glides smoothly
    // on their own screen regardless of how throttled the network is.
    const me = S.members.find(m => m.id === S.myId);
    if (me) { me.lat = lat; me.lng = lng; }
    if (_gpsFirst) {
      S.mLat = lat; S.mLng = lng; S.mZoom = 15;
      _gpsFirst = false;
    }

    // Throttled push of the live pin to Supabase. Always write the very
    // first fix; thereafter only once per profile interval. This is the
    // main battery saver — fewer network/radio wakeups — at the cost of
    // other members seeing your pin update less often in saver mode.
    if (_lastMemberWriteMs === 0 || now - _lastMemberWriteMs >= prof.writeMs) {
      _lastMemberWriteMs = now;
      S.sb.from('keep_members').update({
        lat, lng,
        last_seen: whenIso,
        online: true
      }).eq('id', S.myId).then(() => {});
    }

    // Distance-gated breadcrumb for the 24h trail — but only on the web /
    // PWA path. On native, the FusedLocationProvider receiver owns the
    // trail (it keeps recording while the WebView is suspended), so the
    // JS path stands down to avoid duplicate points. We also skip points
    // inside a saved place so pottering around the house doesn't become a
    // trip (the live pin above still updates).
    if (!S._nativeLocReady && !isInsideAnyPlace(lat, lng)) {
      const histMoved = (_lastHistLat != null) ? distanceM(_lastHistLat, _lastHistLng, lat, lng) : null;
      const sinceHist = _lastHistWriteMs ? now - _lastHistWriteMs : Infinity;
      if (_lastHistWriteMs === 0 ||
          (histMoved != null && histMoved >= TRAIL_STEP_M && sinceHist >= TRAIL_MIN_MS) ||
          (histMoved != null && histMoved >= TRAIL_IDLE_MIN_M && sinceHist >= TRAIL_IDLE_MS)) {
        _lastHistWriteMs = now;
        _lastHistLat = lat; _lastHistLng = lng;
        writeBreadcrumb(lat, lng, whenIso, speed, acc);
      }
    }

    _lastFixLat = lat; _lastFixLng = lng;

    // Geofence detection + redraw run on EVERY fix (cheap + local) so
    // arrivals/departures and the local map stay responsive even when
    // the network writes above are throttled.
    checkGeofenceTransitions(lat, lng, whenIso);
    scheduleDraw();
  }

  // Web / PWA breadcrumb write (native owns this on the app). The trail
  // extends via the location_history realtime subscription — one source
  // for both write paths — so there's no local append here.
  // Set once, for the session, when a database turns out not to have the
  // accuracy column despite reporting a version that should include it.
  // The version is the cheap check; a rejected write is the authoritative
  // one, and this codebase has already seen a version number that promised
  // more than the database contained.
  let _noAccuracyColumn = false;

  async function writeBreadcrumb(lat, lng, iso, speed, acc) {
    if (!S.keepId || !S.myId) return;
    const row = { keep_id: S.keepId, member_id: S.myId, lat, lng, recorded_at: iso };
    // GPS speed feeds the timeline's walk/drive classifier; leave the
    // column NULL when the fix doesn't report one.
    if (typeof speed === 'number' && isFinite(speed) && speed >= 0) row.speed = speed;
    // The fix's own error radius (v15+). Recorded at any value — unlike
    // speed, which is withheld from a fuzzy fix — because the whole point
    // is to be able to check afterwards whether the confident-looking
    // fixes deserved the free pass the write gates give them.
    //
    // S.schemaVersion is null when the version could not be read, and
    // `null >= 15` is false, so an outage omits the field rather than
    // risking a rejected insert. That is the safe direction: the cost is
    // a gap in diagnostics, not a lost trail.
    const sendAcc = !_noAccuracyColumn && S.schemaVersion >= SCHEMA_WITH_ACCURACY
      && typeof acc === 'number' && isFinite(acc) && acc >= 0;
    if (sendAcc) row.accuracy = acc;
    try {
      // supabase-js RESOLVES with { error } rather than throwing on an HTTP
      // error, so the catch below has never seen a 4xx — a rejected
      // breadcrumb was silently dropped with nothing logged anywhere.
      let { error } = await S.sb.from('location_history').insert(row);
      if (error && sendAcc && isMissingColumn(error)) {
        // The column isn't there. Drop it and re-send, then stop trying.
        _noAccuracyColumn = true;
        delete row.accuracy;
        ({ error } = await S.sb.from('location_history').insert(row));
        console.info('breadcrumb: no accuracy column (v15 not applied) — field dropped');
      }
      if (error) console.warn('breadcrumb insert', error.code || '', error.message || '');
    } catch (e) { console.warn('breadcrumb insert', e); }
  }

  // Trim our own breadcrumbs past the timeline window. Runs once on
  // launch and works regardless of whether the JS or the native receiver
  // did the writing. (The v7 migration adds a pg_cron sweep for members
  // whose devices never come back online.)
  //
  // From schema v16, prune_keep_history() instead: breadcrumbs AND check-ins
  // older than 7 days, for EVERY member of the keep. Pruning only your own
  // rows meant a phone tracking headlessly for weeks, never opened, kept
  // everything — and landing/privacy promises deletion after 7 days.
  async function pruneOwnHistory() {
    if (!S.myId) return;
    if (S.schemaVersion >= SCHEMA_WITH_PRUNE) {
      try {
        const { error } = await S.sb.rpc('prune_keep_history');
        if (!error) return;
        console.warn('prune_keep_history', error.code || '', error.message || '');
      } catch (e) { console.warn('prune_keep_history', e); }
      // Fall through: at least trim our own rows.
    }
    const cutoff = new Date(Date.now() - HISTORY_DAYS * 24 * 3600 * 1000).toISOString();
    try {
      await S.sb.from('location_history').delete()
        .eq('member_id', S.myId).lt('recorded_at', cutoff);
    } catch (e) { console.warn('history prune', e); }
  }

  // ── PLACES ─────────────────────────────────────────────────────
  // Haversine great-circle distance in metres. Small-input-safe.
  function distanceM(lat1, lng1, lat2, lng2) {
    const R = 6371000;
    const toRad = (d) => d * Math.PI / 180;
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a = Math.sin(dLat / 2) ** 2 +
              Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) *
              Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(a));
  }

  // True when (lat,lng) is within the radius of any saved place — used to
  // suppress breadcrumbs inside places so home/work movement isn't a trip.
  function isInsideAnyPlace(lat, lng) {
    for (const p of (S.places || [])) {
      if (distanceM(lat, lng, p.lat, p.lng) <= p.radius_m) return true;
    }
    return false;
  }

  // How long an arrival must last before it is announced (4.12.1): the same
  // as the native CONFIRM_DWELL_MS, which cli/test.mjs checks. A drive
  // through a place used to send "arrived" and "left" a minute apart.
  const ARRIVAL_DWELL_MS = 3 * 60_000;

  // Two places that share ground without either lying inside the other: side
  // by side, one place at a time (4.12.1). A home inside a town is nesting,
  // and in both on purpose. GeofenceReceiver.partiallyOverlap is the same.
  function partiallyOverlap(a, b) {
    const d = distanceM(a.lat, a.lng, b.lat, b.lng);
    return d < a.radius_m + b.radius_m
      && d + Math.min(a.radius_m, b.radius_m) > Math.max(a.radius_m, b.radius_m);
  }

  // The web app's arrivals and departures from one fix (4.12.1), by the
  // native rules (GeofenceReceiver), for a browser with no native plugin.
  // Pure, for cli/test.mjs. `inside` is every place the fix is in; `held`
  // the arrivals among them not yet announced, id → { t }.
  //  - Every arrival is held, and announced for its own time once it has
  //    lasted ARRIVAL_DWELL_MS. One that ends first is never announced, and
  //    nor is its departure: a drive through says nothing.
  //  - Of places side by side that overlap, the one pickPlace chooses is
  //    where they are. A held place that is not the pick is blocked, and its
  //    dwell starts again from the first fix that picks it. When it is
  //    announced, the overlapping place the family was told they were at is
  //    announced as left a millisecond earlier, and held again, blocked, so
  //    that it says nothing when they leave it.
  // The native side has Play Services and fuzzy fixes to weigh; this has a
  // position every fix and nothing else, so it needs neither.
  function arrivalSteps(places, inside, held, lat, lng, nowMs) {
    const byId = new Map(places.map(p => [p.id, p]));
    const nowIn = new Set(places.filter(p => distanceM(lat, lng, p.lat, p.lng) <= p.radius_m).map(p => p.id));
    const nextHeld = new Map(held);
    const arrive = [], leave = [];
    for (const id of inside) {
      if (nowIn.has(id) && byId.has(id)) continue;
      if (nextHeld.delete(id)) continue;     // never announced, so nor is this
      if (byId.has(id)) leave.push({ id, t: nowMs });
    }
    for (const id of nowIn) if (!inside.has(id)) nextHeld.set(id, { t: nowMs, blocked: false });
    for (const [id, h] of [...nextHeld]) {
      const p = byId.get(id);
      if (!p || !nowIn.has(id)) { nextHeld.delete(id); continue; }
      const rivals = places.filter(q => q.id !== id && nowIn.has(q.id) && partiallyOverlap(p, q));
      if (rivals.length && pickPlace([p, ...rivals], lat, lng) !== p) {
        nextHeld.set(id, { t: nowMs, blocked: true });
        continue;
      }
      if (h.blocked) { nextHeld.set(id, { t: nowMs, blocked: false }); continue; }
      if (nowMs - h.t < ARRIVAL_DWELL_MS) continue;
      nextHeld.delete(id);
      for (const r of rivals) {
        if (nextHeld.has(r.id)) continue;
        nextHeld.set(r.id, { t: nowMs, blocked: true });
        leave.push({ id: r.id, t: h.t - 1 });
      }
      arrive.push({ id, t: h.t });
    }
    return { inside: nowIn, held: nextHeld, arrive, leave };
  }

  // Called from pushLocation on every GPS tick. The rules are arrivalSteps';
  // this files what it decides and keeps keep_members.last_place_id with it.
  async function checkGeofenceTransitions(lat, lng, whenIso) {
    if (!S.places || !S.places.length || !S.myId) return;
    const me = S.members.find(m => m.id === S.myId);
    const myName = me ? me.name : 'Someone';
    const myAv = me ? me.avatar : '📍';
    const nowMs = Date.parse(whenIso || '') || Date.now();
    // Decided and stored before anything is awaited, so a fix landing while
    // this one's writes are in flight starts from the new state.
    const step = arrivalSteps(S.places, S.insidePlaces, S.heldPlaces, lat, lng, nowMs);
    S.insidePlaces = step.inside;
    S.heldPlaces = step.held;
    // When the native plugin is handling transitions, Google Play
    // Services is already firing ENTER/EXIT and the BroadcastReceiver
    // is writing check-ins directly. We still maintain the insidePlaces
    // Set locally so the "You are here" UI label stays responsive
    // between GPS fixes, but we must NOT duplicate the DB writes.
    if (S._nativeGeoReady) return;
    const file = (p, type, t) => S.sb.from('checkins').insert({
      keep_id: S.keepId,
      member_id: S.myId,
      member_name: myName,
      member_avatar: myAv,
      type,
      place: p.icon + ' ' + p.name,
      // v13: `place` is a display string composed right here, so it
      // can't be matched back to a place after a rename. place_id is
      // what the per-place mute rule joins on.
      place_id: p.id,
      created_at: new Date(t).toISOString()
    });
    const announcedHere = () => S.places.filter(x => S.insidePlaces.has(x.id) && !S.heldPlaces.has(x.id));
    // Departures first: a hand-over's comes before the arrival it makes way for.
    for (const l of step.leave) {
      const p = S.places.find(x => x.id === l.id);
      if (!p) continue;
      const { error } = await file(p, 'left', l.t);
      // 4.11.1: postgrest-js resolves { error } rather than throwing, so a
      // failed write used to be marked as handled and never filed. Put the
      // place back as announced, and the next fix tries again. A hand-over's
      // place is still inside, so there is nothing to put back.
      if (error) {
        console.warn('departure not filed', error);
        if (!S.insidePlaces.has(p.id)) { S.insidePlaces = new Set(S.insidePlaces).add(p.id); }
        continue;
      }
      // Only if this was the one they were in. Still at another place, that
      // one, chosen as the native side chooses (4.12.1); it was null.
      if (me && me.last_place_id === p.id && !step.arrive.length) {
        const still = pickPlace(announcedHere(), lat, lng);
        await S.sb.from('keep_members').update({ last_place_id: still ? still.id : null })
          .eq('id', S.myId);
      }
    }
    for (const a of step.arrive) {
      const p = S.places.find(x => x.id === a.id);
      if (!p) continue;
      const { error } = await file(p, 'arrived', a.t);
      // Held again, so the next fix tries again (as above).
      if (error) { console.warn('arrival not filed', error); S.heldPlaces.set(p.id, { t: a.t, blocked: false }); continue; }
      await S.sb.from('keep_members').update({ last_place_id: p.id })
        .eq('id', S.myId);
    }
  }

  // The smallest alert area a place can be saved with (4.12.0; it was 25 m).
  // Android's own geofencing guide puts the minimum at 100 to 150 m, because a
  // phone's position from Wi-Fi is only good to about 50 m: a smaller fence
  // sees someone arrive and leave while they sit still. An older, smaller
  // place keeps its size until someone saves it, and then becomes 100 m, even
  // when only its name changed; the editor says so first (openPlaceEditor).
  // Nothing enlarges it unasked: the database still allows 25 m, for those
  // places and for older apps, and arming a bigger fence on the phone than
  // the database holds would be the divergence bug.
  const PLACE_MIN_RADIUS_M = 100;

  async function addPlace(fields) {
    const name = (fields.name || '').trim();
    if (!name) { toast('Place needs a name', 'err'); return false; }
    const icon = fields.icon || '📍';
    const radius_m = Math.max(PLACE_MIN_RADIUS_M, Math.min(2000, Number(fields.radius_m) || 100));
    const { error } = await S.sb.from('keep_places').insert({
      keep_id: S.keepId,
      name, icon, radius_m,
      lat: fields.lat, lng: fields.lng,
      created_by: S.user.id
    });
    if (error) { toast('Could not add place: ' + mapRpcError(error), 'err'); return false; }
    toast(icon + ' ' + name + ' saved', 'ok');
    return true;
  }

  async function updatePlace(id, fields) {
    const name = (fields.name || '').trim();
    if (!name) { toast('Place needs a name', 'err'); return false; }
    const icon = fields.icon || '📍';
    const radius_m = Math.max(PLACE_MIN_RADIUS_M, Math.min(2000, Number(fields.radius_m) || 100));
    const patch = { name, icon, radius_m };
    // lat/lng only update if they were dragged (currently we keep them).
    if (typeof fields.lat === 'number') patch.lat = fields.lat;
    if (typeof fields.lng === 'number') patch.lng = fields.lng;
    const { error } = await S.sb.from('keep_places').update(patch).eq('id', id);
    if (error) { toast('Could not update place: ' + error.message, 'err'); return false; }
    toast(icon + ' ' + name + ' updated', 'ok');
    return true;
  }

  async function deletePlace(id) {
    const p = S.places.find(x => x.id === id);
    if (!p) return;
    if (!confirm('Delete place "' + p.name + '"?')) return;
    // Optimistic: drop from local state and re-render so the user sees
    // immediate feedback. Realtime DELETE may or may not arrive (it
    // requires REPLICA IDENTITY FULL on keep_places — see v4.1 migration);
    // either way this path keeps the UI in sync. Roll back on error.
    const idx = S.places.findIndex(x => x.id === id);
    const wasInside = S.insidePlaces.has(id);
    S.places = S.places.filter(x => x.id !== id);
    S.insidePlaces.delete(id);
    renderPlaces();
    drawMap();
    const { error } = await S.sb.from('keep_places').delete().eq('id', id);
    if (error) {
      S.places.splice(Math.max(0, idx), 0, p);
      if (wasInside) S.insidePlaces.add(id);
      renderPlaces();
      drawMap();
      toast('Could not delete place', 'err');
    }
  }

  // ── PLACES UI ──────────────────────────────────────────────────
  // What the place rows read from the member list: everyone else, by name,
  // and my own notify switch (placeNotifySummary).
  function placesMemberSig() {
    const me = myMember();
    return (me && me.notify_on_checkin === false ? 'off' : 'on') + '|' +
      S.members.filter(m => m.id !== S.myId).map(m => m.id + ':' + m.name).join('|');
  }

  // Called by renderMembers. A member removed, approved or renamed left the
  // place rows as they were, so a row went on saying "🔕 Not person1" about
  // someone deleted, while the sheet showed the person who rejoined under
  // that name as ON (4.11.5). Only when the signature moves, though:
  // renderMembers runs on every pin update, and a list rebuilt every few
  // seconds can swallow a tap.
  function renderPlacesIfMembersChanged() {
    // At launch the members land first. Drawn then, an unread list would say
    // "No saved places yet", and go on saying it if the read failed.
    if (!S._placesLoaded) return;
    if (placesMemberSig() === S._placesMemberSig) return;
    renderPlaces();
    if (S.placeNotifyFor) renderPlaceNotifySheet();
  }

  function renderPlaces() {
    const host = $('places-list');
    if (!host) return;
    S._placesMemberSig = placesMemberSig();
    clear(host);
    if (!S.places.length) {
      host.appendChild(el('div', { class: 'empty' }, [
        el('div', { class: 'big', text: '📍' }),
        'No saved places yet'
      ]));
      return;
    }
    const others = S.members.filter(m => m.id !== S.myId);
    for (const p of S.places) {
      const inside = S.insidePlaces.has(p.id);
      const mutedHere = others.filter(m => isMuted(m.id, p.id));
      host.appendChild(el('div', {
        class: 'pl-item' + (inside ? ' here' : ''),
        dataset: { action: 'focus-place', id: p.id }
      }, [
        el('div', { class: 'pl-ic', text: p.icon }),
        el('div', { class: 'pl-main' }, [
          el('div', { class: 'pl-nm', text: p.name }),
          el('div', { class: 'pl-sub', text: (inside ? 'You are here · ' : '') + p.radius_m + 'm radius' }),
          // Say what the setting IS, on the row, so it doesn't take a tap
          // to find out that you have muted someone here and forgotten.
          el('div', { class: 'pl-note', text: placeNotifySummary(p, others, mutedHere) })
        ]),
        el('button', {
          class: 'pl-btn' + (mutedHere.length ? ' muted' : ''),
          dataset: { action: 'place-notify', id: p.id },
          'aria-label': 'Who to notify me about at ' + p.name,
          text: mutedHere.length ? '🔕' : '🔔'
        }),
        el('button', {
          class: 'pl-btn',
          dataset: { action: 'edit-place', id: p.id },
          'aria-label': 'Edit place',
          html: iconSvg('pencil', 18)
        }),
        el('button', {
          class: 'pl-btn danger',
          dataset: { action: 'delete-place', id: p.id },
          'aria-label': 'Delete place',
          html: iconSvg('trash-2', 18)
        })
      ]));
    }
  }

  // One line describing who this place will notify me about.
  function placeNotifySummary(p, others, mutedHere) {
    const me = myMember();
    if (me && me.notify_on_checkin === false) return '🔕 All notifications are off';
    if (!others.length) return '';
    if (!mutedHere.length) return '🔔 Everyone';
    if (mutedHere.length === others.length) return '🔕 Nobody';
    // Naming them is more useful than a count while a family is small,
    // and a family that outgrows it gets the count.
    if (mutedHere.length <= 2) {
      return '🔕 Not ' + mutedHere.map(m => m.name).join(' or ');
    }
    return '🔔 ' + (others.length - mutedHere.length) + ' of ' + others.length;
  }

  // ── PER-PLACE NOTIFY SHEET ─────────────────────────────────────
  function openPlaceNotify(placeId) {
    S.placeNotifyFor = placeId;
    renderPlaceNotifySheet();
    closeDrawer();
    const sheet = $('pn-sheet');
    const scrim = $('pn-scrim');
    showSheet(sheet);
    if (scrim) scrim.classList.add('on');
    document.body.classList.add('sheet-open');
  }

  function closePlaceNotify() {
    const sheet = $('pn-sheet');
    const scrim = $('pn-scrim');
    if (sheet) sheet.classList.remove('open', 'half', 'full');
    if (scrim) scrim.classList.remove('on');
    document.body.classList.remove('sheet-open');
    S.placeNotifyFor = null;
  }

  function renderPlaceNotifySheet() {
    const p = S.places.find(x => x.id === S.placeNotifyFor);
    const host = $('pn-list');
    if (!p || !host) return;

    const title = $('pn-title');
    if (title) title.textContent = p.icon + ' ' + p.name;

    const me = myMember();
    const globallyOff = !!(me && me.notify_on_checkin === false);
    const warn = $('pn-global-off');
    if (warn) warn.style.display = globallyOff ? 'block' : 'none';

    clear(host);
    const others = S.members.filter(m => m.id !== S.myId);
    if (!others.length) {
      host.appendChild(el('div', { class: 'empty' }, ['Nobody else in your Keep yet']));
      return;
    }
    for (const m of others) {
      const on = !isMuted(m.id, p.id);
      const cb = el('input', {
        type: 'checkbox',
        id: 'pn-' + m.id,
        dataset: { action: 'toggle-place-notify', id: m.id }
      });
      cb.checked = on;
      cb.disabled = globallyOff;
      host.appendChild(el('div', { class: 'setting-row' }, [
        el('span', { class: 'setting-lbl' }, [
          el('span', { class: 'pn-av', text: m.avatar || '🙂' }),
          m.name
        ]),
        el('label', { class: 'switch', for: 'pn-' + m.id }, [
          cb,
          el('span', { class: 'switch-slider' })
        ])
      ]));
    }
  }

  // Mute = INSERT a row, un-mute = DELETE it. Optimistic with rollback,
  // same shape as toggleNotify.
  async function togglePlaceNotify(t, subjectId) {
    const placeId = S.placeNotifyFor;
    if (!placeId || !S.myId) return;
    const wantOn = !!t.checked;          // checked = notify me = no row
    const k = prefKey(subjectId, placeId);
    const member = S.members.find(m => m.id === subjectId);
    const name = member ? member.name : 'them';

    if (wantOn) S.notifyPrefs.delete(k); else S.notifyPrefs.add(k);
    renderPlaces();

    let error;
    if (wantOn) {
      ({ error } = await S.sb.from('keep_notify_prefs').delete()
        .eq('member_id', S.myId)
        .eq('subject_member_id', subjectId)
        .eq('place_id', placeId));
    } else {
      ({ error } = await S.sb.from('keep_notify_prefs').insert({
        keep_id: S.keepId,
        member_id: S.myId,
        subject_member_id: subjectId,
        place_id: placeId
      }));
    }

    if (error) {
      // Put the Set and the switch back — a preference that looks saved
      // and isn't is worse than one that visibly failed.
      if (wantOn) S.notifyPrefs.add(k); else S.notifyPrefs.delete(k);
      t.checked = !wantOn;
      renderPlaces();
      toast('Could not save that: ' + error.message, 'err');
      return;
    }
    const place = S.places.find(x => x.id === placeId);
    const where = place ? place.name : 'this place';
    toast(wantOn ? '🔔 ' + name + ' at ' + where : '🔕 Muted ' + name + ' at ' + where, 'ok');
  }

  function initPlaceIconPicker() {
    const host = $('pe-icons');
    if (!host) return;
    clear(host);
    PLACE_ICONS.forEach((ic, i) => {
      host.appendChild(el('div', {
        class: 'av' + (ic === S.placeIcon ? ' on' : (i === 0 && !S.placeIcon ? ' on' : '')),
        dataset: { action: 'pick-place-icon', icon: ic },
        text: ic
      }));
    });
  }

  function pickPlaceIcon(node, icon) {
    node.closest('.av-row')?.querySelectorAll('.av').forEach(e => e.classList.remove('on'));
    node.classList.add('on');
    S.placeIcon = icon;
  }

  // Said in the editor when the place being saved overlaps another side by
  // side (4.12.1). A warning, never a block: a home next to its school cannot
  // be kept apart at the 100 m minimum. Where they share ground, someone
  // counts as at whichever middle is nearer (arrivalSteps and
  // GeofenceReceiver), so the alert as they cross between them comes where
  // that changes rather than at either edge. A place inside another, a home
  // inside a town, is not this: each keeps its own alerts. Where a smaller
  // radius on the slider would keep them apart, it says how small; when even
  // the minimum overlaps, it doesn't.
  function overlapNote(lat, lng, radius, selfId) {
    const self = { lat, lng, radius_m: radius };
    const hits = [];
    let apart = Infinity;
    for (const p of (S.places || [])) {
      if (p.id === selfId || !partiallyOverlap(self, p)) continue;
      hits.push(p.icon + ' ' + p.name);
      apart = Math.min(apart, distanceM(lat, lng, p.lat, p.lng) - p.radius_m);
    }
    if (!hits.length) return '';
    const names = hits.length === 1 ? hits[0]
      : hits.slice(0, -1).join(', ') + ' and ' + hits[hits.length - 1];
    const fit = Math.floor(apart / 5) * 5;
    return 'Overlaps ' + names + '. Where they share ground, someone counts as at whichever ' +
      'middle they are nearer, so alerts as they go between them come partway across.' +
      (fit >= PLACE_MIN_RADIUS_M ? ' A radius of ' + fit + 'm or less keeps them apart.' : '');
  }

  function renderOverlapNote() {
    const note = $('pe-overlap-note');
    if (!note) return;
    const pk = S.placePicker;
    const text = pk ? overlapNote(pk.lat, pk.lng, S.placeRadius || PLACE_MIN_RADIUS_M, pk.id) : '';
    note.hidden = !text;
    note.textContent = text;
  }

  // A live pin older than this may no longer be where the person is: a still
  // phone refreshes its pin only every PIN_EVERY_* and a doze-bound or
  // switched-off one not at all. Warned about, never blocked.
  const PIN_STALE_MS = 30 * 60 * 1000;

  // opts.member: the sheet was opened from that member's balloon, so say whose
  // position this is and how old it is — the coordinates alone don't.
  function openPlaceEditor(lat, lng, existingId, opts) {
    if (typeof lat !== 'number' || typeof lng !== 'number') {
      toast('No location yet. Grant location permission first', 'err');
      return;
    }
    const existing = existingId ? S.places.find(p => p.id === existingId) : null;
    const editing = !!existing;

    S.placePicker = { lat, lng, id: editing ? existing.id : null };
    S.placeIcon = editing ? existing.icon : PLACE_ICONS[0];
    S.placeRadius = editing ? Math.max(existing.radius_m, PLACE_MIN_RADIUS_M) : PLACE_MIN_RADIUS_M;

    // Title + CTA copy reflect mode.
    const title = $('pe-title');
    if (title) title.textContent = editing ? 'Edit Place' : 'New Place';
    const saveBtn = $('pe-save');
    if (saveBtn) saveBtn.innerHTML = iconSvg('save') + ' ' + (editing ? 'Update place' : 'Save place');

    // Form values.
    const nameIn = $('pe-name');
    if (nameIn) {
      nameIn.value = editing ? existing.name : '';
      setTimeout(() => nameIn.focus(), 250);
    }
    const rIn = $('pe-radius');
    if (rIn) rIn.value = String(S.placeRadius);
    const rNote = $('pe-radius-note');
    if (rNote) {
      const small = editing && existing.radius_m < PLACE_MIN_RADIUS_M;
      rNote.hidden = !small;
      // True wherever the slider is moved to, so it never needs redrawing.
      rNote.textContent = !small ? '' : 'This place has a ' + existing.radius_m +
        'm radius. The smallest is now ' + PLACE_MIN_RADIUS_M + 'm, so saving makes it bigger.';
    }
    const rLbl = $('pe-radius-lbl');
    if (rLbl) rLbl.textContent = String(S.placeRadius);
    renderOverlapNote();
    const coord = $('pe-coord');
    if (coord) coord.textContent = '📍 ' + lat.toFixed(5) + ', ' + lng.toFixed(5);
    // Directly under the title, not in pe-coord, which sits low in the sheet:
    // this is the line that says what just happened.
    const who = $('pe-who');
    if (who) {
      const m = !editing && opts && opts.member;
      const seenMs = m && m.last_seen ? new Date(m.last_seen).getTime() : NaN;
      const stale = !!m && Date.now() - seenMs > PIN_STALE_MS;
      who.hidden = !m;
      who.classList.toggle('stale', stale);
      who.textContent = !m ? '' : m.avatar + ' At ' +
        (m.id === S.myId ? 'your' : m.name + '’s') + ' location' +
        (m.last_seen ? ' · ' + timeAgo(m.last_seen) : '') +
        (stale ? ' (may be out of date)' : '');
    }

    initPlaceIconPicker();

    // Close the drawer so the map (and preview ring) is visible behind the sheet.
    closeDrawer();

    // At full height, like every sheet, so Save is never below the fold.
    const sheet = $('place-sheet');
    const scrim = $('place-sheet-scrim');
    showSheet(sheet);
    if (scrim) scrim.classList.add('on');
    document.body.classList.add('sheet-open');

    // Put the place, and its preview ring, in the middle of the map that
    // still shows above the sheet. Centred on the screen, a full-height
    // sheet would cover it.
    S.mZoom = Math.max(S.mZoom, 15);
    const c = aboveSheet(sheet, lat, lng);
    S.mLat = c.lat; S.mLng = c.lng;
    drawMap();
  }

  // The map centre that puts (lat, lng) halfway down the strip of map left
  // above an open sheet. The sheet is measured, not its keyboard lift: the
  // keyboard comes and goes, and the place should sit where it will be seen
  // once it has gone. Too thin a strip, and it stays centred.
  function aboveSheet(sheet, lat, lng) {
    const wrap = $('map-wrap');
    if (!sheet || !wrap) return { lat, lng };
    const m = wrap.getBoundingClientRect();
    const top = window.innerHeight - sheet.getBoundingClientRect().height;
    const strip = Math.min(m.bottom, top) - m.top;
    if (strip < 120 || top >= m.bottom) return { lat, lng };
    return panFrom(lat, lng, 0, strip / 2 - m.height / 2);
  }

  function cancelPlaceEdit() {
    const sheet = $('place-sheet');
    const scrim = $('place-sheet-scrim');
    if (sheet) sheet.classList.remove('open', 'half', 'full', 'dragging');
    if (scrim) scrim.classList.remove('on');
    document.body.classList.remove('sheet-open');
    S.placePicker = null;
    drawMap();
  }

  // Drag/tap gesture for EVERY sheet that has a handle (not just the place
  // editor). Position is driven by an inline translateY offset, never by
  // mutating height — the old code grew style.height while the .half class
  // pinned the visible height to 380px, so dragging revealed nothing and the
  // action button (e.g. "Update place") stayed unreachable. On release we snap
  // to full / half / close; a tap toggles half<->full. Gated to touch: on
  // desktop the sheet is a centered modal and the X is the control.
  // Every sheet opens at its full height (4.11.3): the content's own height,
  // up to near the top of the screen. Eight of them used to open at the
  // 380px peek, which hid whatever sat lower, Save and Update included,
  // behind a drag that people didn't know to make. Dragging down to the peek
  // is still there for anyone who wants more of the map. One opener, so no
  // sheet can be left behind on the old rule.
  function showSheet(sheet) {
    if (!sheet) return;
    sheet.classList.remove('half', 'dragging');
    sheet.style.transform = '';
    sheet.classList.add('full', 'open');
  }

  // With the keyboard up, a sheet at the peek shows only its top 380px above
  // the keyboard, and the field being typed into can be under it. It goes to
  // full and stays there: dropping back when the keyboard closes is what
  // hid the Update button.
  function expandOpenSheets() {
    document.querySelectorAll('.sheet.open.half').forEach((s) => {
      s.classList.remove('half');
      s.classList.add('full');
    });
  }

  const SHEET_PEEK = 380; // must match .sheet.half translateY(calc(100% - 380px))
  function initSheets() {
    const sheets = Array.from(document.querySelectorAll('.sheet'))
      .filter((s) => s.querySelector('.sheet-handle'));
    if (!sheets.length) return;
    const coarse = () => window.matchMedia('(pointer: coarse)').matches;
    let active = null, startY = 0, baseT = 0, boxH = 0, moved = 0, downT = 0;
    let lastY = 0, lastT = 0, prevY = 0, prevT = 0;

    const stateOffset = (sheet, H) =>
      sheet.classList.contains('full') ? 0 : Math.max(0, H - SHEET_PEEK);

    const onDown = (sheet, e) => {
      if (!coarse()) return; // desktop: no drag, use the X
      if (!sheet.classList.contains('open')) return; // never drag a parked/closed sheet
      const pt = e.touches ? e.touches[0] : e;
      active = sheet;
      boxH = sheet.getBoundingClientRect().height;
      baseT = stateOffset(sheet, boxH);
      startY = prevY = lastY = pt.clientY;
      downT = prevT = lastT = performance.now();
      moved = 0;
      sheet.classList.add('dragging');
    };
    const onMove = (e) => {
      if (!active) return;
      const pt = e.touches ? e.touches[0] : e;
      const dy = pt.clientY - startY;
      moved = Math.max(moved, Math.abs(dy));
      let t = baseT + dy;
      if (t < 0) t = 0; else if (t > boxH) t = boxH;
      active.style.transform = 'translateY(' + t + 'px)';
      prevY = lastY; prevT = lastT;
      lastY = pt.clientY; lastT = performance.now();
      if (e.cancelable) e.preventDefault(); // stop the map/body scrolling under us
    };
    const onUp = () => {
      if (!active) return;
      const sheet = active; active = null;
      sheet.classList.remove('dragging');
      const H = boxH;
      const m = /translateY\(([-\d.]+)px\)/.exec(sheet.style.transform || '');
      const t = m ? parseFloat(m[1]) : baseT;
      sheet.style.transform = ''; // hand back to the class-based transforms
      const v = (lastY - prevY) / Math.max(1, lastT - prevT); // px/ms, +ve = down
      const dur = performance.now() - downT;

      if (moved < 6 && dur < 300) { // tap → toggle half<->full
        const full = sheet.classList.toggle('full');
        sheet.classList.toggle('half', !full);
        return;
      }
      const visible = H - t;
      if (visible < 140 || v > 1.1) { // dragged/flicked down → close via the sheet's own closer
        const act = sheet.querySelector('.sheet-x')?.dataset.action;
        if (act && ACTIONS[act]) ACTIONS[act]();
        else sheet.classList.remove('open', 'half', 'full');
        return;
      }
      if (visible > (SHEET_PEEK + H) / 2) {
        sheet.classList.remove('half'); sheet.classList.add('full');
      } else {
        sheet.classList.remove('full'); sheet.classList.add('half');
      }
    };

    sheets.forEach((sheet) => {
      const handle = sheet.querySelector('.sheet-handle');
      handle.addEventListener('touchstart', (e) => onDown(sheet, e), { passive: true });
      handle.addEventListener('mousedown', (e) => onDown(sheet, e));
    });
    window.addEventListener('touchmove', onMove, { passive: false });
    window.addEventListener('mousemove', onMove);
    window.addEventListener('touchend', onUp);
    window.addEventListener('mouseup', onUp);
  }

  function initKeyboardInsets() {
    // --kb is how much of the page the keyboard covers, and the open sheet
    // and the login card sit that far up. What decides it on Android is the
    // window, not the Keyboard plugin's resize setting (that one is iOS
    // only): up to Android 15, where the edge-to-edge opt-out holds, Android
    // shrinks the WebView for the keyboard, and on 16 it doesn't, so the
    // keyboard overlaps. 4.8.2 lifted by the plugin's keyboardHeight either
    // way. That double-counted where the WebView had already shrunk, and
    // over-lifted by the navigation bar where it hadn't: the gap owners saw
    // between the keyboard and a sheet. Since 4.11.3 the native side measures
    // the overlap itself (NativeGeofence.keyboardOcclusion), which is 0 where
    // the WebView shrank. visualViewport drives it on the PWA.
    const root = document.documentElement;
    let kb = -1, kbOpen = false;
    const setKb = (px) => {
      const v = Math.max(0, Math.round(px || 0));
      if (v === kb) return;
      kb = v;
      root.style.setProperty('--kb', v + 'px');
    };
    setKb(0);
    const KB = window.Capacitor?.Plugins?.Keyboard;
    const native = KB && typeof KB.addListener === 'function';
    const NG = nativeGeo();
    const measured = native && NG && typeof NG.keyboardOcclusion === 'function';
    const measure = async (fallback) => {
      let h = fallback;
      if (measured) {
        try {
          const r = await NG.keyboardOcclusion();
          if (r && typeof r.height === 'number') h = r.height;
        } catch (_) {}
      }
      if (!kbOpen) return;    // the keyboard may have gone while we asked
      const was = kb;
      setKb(h);
      if (kb !== was) setTimeout(keepFocusVisible, 220);   // after the sheet's move
    };
    if (native) {
      KB.addListener('keyboardWillShow', (info) => {
        kbOpen = true;
        expandOpenSheets();
        measure(info && info.keyboardHeight);
      });
      // The end of the keyboard's animation, when the layout has settled.
      KB.addListener('keyboardDidShow', (info) => { if (kbOpen) measure(info && info.keyboardHeight); });
      KB.addListener('keyboardWillHide', () => { kbOpen = false; setKb(0); });
      // Turning the phone with the keyboard up changes both.
      window.addEventListener('resize', () => { if (kbOpen) measure(kb); });
    }
    const vv = window.visualViewport;
    if (vv && !measured) {
      const onVV = () => {
        const occluded = window.innerHeight - (vv.height + vv.offsetTop);
        const val = occluded > 80 ? occluded : 0; // ignore small browser-UI shifts
        if (native) {
          // Refine the native lift to the exact occlusion, but never zero it
          // while the keyboard is up — keyboardWillHide owns closing.
          if (kbOpen && val > 0) setKb(val);
        } else {
          setKb(val);
        }
      };
      vv.addEventListener('resize', onVV);
      vv.addEventListener('scroll', onVV);
    }
    // Keep the focused field visible within a tall sheet or the login card:
    // when it is focused, and again once the sheet has settled at its new
    // height above the keyboard.
    document.addEventListener('focusin', (e) => {
      const el = e.target;
      if (!el || !el.matches || !el.matches('input, textarea')) return;
      setTimeout(keepFocusVisible, 250);
    });
  }

  function keepFocusVisible() {
    const el = document.activeElement;
    if (!el || !el.matches || !el.matches('input, textarea')) return;
    try { el.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (_) {}
  }

  async function savePlaceFromForm() {
    if (!S.placePicker) { cancelPlaceEdit(); return; }
    const name = $('pe-name')?.value || '';
    const radius_m = Number($('pe-radius')?.value) || 100;
    const { lat, lng, id } = S.placePicker;
    const ok = id
      ? await updatePlace(id, { name, icon: S.placeIcon, radius_m })
      : await addPlace({ name, icon: S.placeIcon, radius_m, lat, lng });
    if (ok) cancelPlaceEdit();
  }

  function editPlace(id) {
    hidePop();
    const p = S.places.find(x => x.id === id);
    if (!p) return;
    openPlaceEditor(p.lat, p.lng, p.id);
  }

  function addPlaceAtMyLocation() {
    const me = S.members.find(m => m.id === S.myId);
    let lat = me && me.lat, lng = me && me.lng;
    if (lat == null || lng == null) {
      // Fall back to current map centre so the user can still drop a pin
      // before first GPS fix — they can walk into range later.
      lat = S.mLat; lng = S.mLng;
    }
    openPlaceEditor(lat, lng);
  }

  // "Add place here" in a member's map balloon. The member is read at TAP
  // time, so the place goes where they are now rather than where they were
  // when the balloon opened. It is their live pin (keep_members.lat/lng) — the
  // position the family already sees, so nothing new is fetched or stored.
  function addPlaceAtMember(id) {
    hidePop();
    const m = S.members.find(x => x.id === id);
    if (!m || m.lat == null || m.lng == null) { toast('No location for them yet', 'err'); return; }
    // Paused means their position is hidden from the family; the frozen last
    // fix must not come back out through the place editor's coordinates.
    if (isPausedRow(m)) { toast('Their location is paused', 'err'); return; }
    openPlaceEditor(m.lat, m.lng, null, { member: m });
  }

  function focusPlace(id) {
    const p = S.places.find(x => x.id === id);
    if (!p) return;
    S.mLat = p.lat; S.mLng = p.lng; S.mZoom = 16;
    drawMap();
    $('sidebar')?.classList.remove('mob');
  }

  // THE RULE (4.13.2): on the Android app NOTHING raises a system permission
  // dialog except the person tapping Allow on a row of the setup sheet. Play
  // requires the disclosure to precede the request and the request to follow
  // an affirmative action. And a tester's phone with location declined
  // (2026-11-18) showed what asking on our own costs: the sheet over every
  // launch, the dialog or a red toast on every return, an app that looked
  // broken until it was given up on.
  //
  // Until 4.13.2 this was a flag (_disclosurePending) holding the requests
  // only while the first-run sheet was up, and it was got wrong three times,
  // each time by fixing one call site instead of the rule. Launch and resume
  // now only check (haveLocation, Push.checkPermissions), so the set of
  // things that may ask is closed. They are the setup sheet's own:
  //
  //   requestLocationPermission()   fine + coarse       setupFixLocation
  //   requestBackgroundLocation     "all the time"       setupFixBackground
  //   requestActivityRecognition    Physical activity    setupFixActivity
  //   initPushNotifications(true)   POST_NOTIFICATIONS   setupFixNotifications
  //
  // and two that would ask by themselves, gated on haveLocation():
  //
  //   startGPS() watchPosition      @capacitor/geolocation asks when called
  //                                 without permission
  //   onResume() getCurrentPosition the same; the whole block is skipped,
  //                                 because falling through to
  //                                 navigator.geolocation prompts via the
  //                                 WebView
  //
  // Anything added that can raise a dialog belongs in one of the two lists.

  // Whether Roamkeep may use precise location, found out without asking: a
  // check never raises a dialog. The native answer is the one the tracking
  // service gets; the geolocation plugin's own check only where it is missing.
  async function haveLocation() {
    if (!isNative()) return true;
    const st = await setupStatus();
    if (st) return !!st.fineLocation;
    const Geo = window.Capacitor?.Plugins?.Geolocation;
    try {
      const p = Geo && typeof Geo.checkPermissions === 'function' ? await Geo.checkPermissions() : null;
      return !!p && p.location === 'granted';
    } catch (_) { return false; }
  }

  // The tap on Allow in the setup sheet's Location row, and nothing else.
  // Answers 'granted', 'approximate' or 'denied' (null if it could not ask),
  // with how long Android took, which says whether a dialog was shown at all.
  async function requestLocationPermission() {
    const t0 = Date.now();
    let status = null;
    const NG = nativeGeo();
    if (NG && typeof NG.requestLocation === 'function') {
      try { const r = await NG.requestLocation(); status = (r && r.status) || null; } catch (_) {}
    } else {
      const Geo = window.Capacitor?.Plugins?.Geolocation;
      try {
        const p = Geo && Geo.requestPermissions ? await Geo.requestPermissions({ permissions: ['location'] }) : null;
        if (p) status = p.location === 'granted' ? 'granted' : 'denied';
      } catch (_) { /* refused outright, e.g. with the phone's Location off */ }
    }
    return { status, ms: Date.now() - t0 };
  }

  async function startGPS() {
    // While the user has paused their own location, arm nothing — the
    // pause has to actually stop tracking, not just flag a column. The
    // auto-resume watcher re-runs startGPS + initNativeGeofence at expiry.
    if (isPausedRow(myMember())) return;
    if (isNative()) {
      // Without location there is nothing to start, and watchPosition below
      // would ask for it by itself (see THE RULE). The native call still
      // goes: refused, it records the stop once and tells the family.
      if (!(await haveLocation())) { startNativeLocationUpdates(); return; }
      const Geo = window.Capacitor.Plugins && window.Capacitor.Plugins.Geolocation;

      // Background trail + live pin: our own foreground service owns the
      // FusedLocation updates (via LocationUpdateReceiver). It survives
      // the app being backgrounded/killed and keeps the app out of the
      // App Standby throttle — the reliable path that replaced the
      // community background-geolocation plugin.
      startNativeLocationUpdates();

      // Foreground smoothness: a plain @capacitor/geolocation watch gives
      // frequent updates on the user's own map while the app is open.
      // Foreground-only — when backgrounded, the native service takes over.
      if (Geo && Geo.watchPosition) {
        try {
          S.geoWatchId = await Geo.watchPosition(
            { enableHighAccuracy: true, timeout: 20000 },
            (pos, err) => {
              if (err || !pos || !pos.coords) return;
              pushLocation(pos.coords.latitude, pos.coords.longitude, pos.timestamp,
                pos.coords.speed, pos.coords.accuracy);
            }
          );
        } catch (e) { console.warn('watchPosition failed', e); }
      }
      return;
    }

    // Web / PWA path
    if (!navigator.geolocation) return;
    navigator.geolocation.watchPosition(
      (pos) => pushLocation(pos.coords.latitude, pos.coords.longitude, pos.timestamp,
        pos.coords.speed, pos.coords.accuracy),
      null,
      { enableHighAccuracy: true, maximumAge: 10000, timeout: 20000 }
    );
  }

  // Live / Stale header badge. When the BG-geolocation watcher hasn't
  // pushed a fix in > STALE_LBL_MS the badge flips to a tap-to-refresh
  // affordance — much better than the user wondering whether the app
  // froze. Tap fires the same recovery path as appStateChange.active.
  const STALE_LBL_MS = 5 * 60 * 1000;
  function refreshLiveBadge() {
    const badge = $('live-badge');
    const lbl = $('live-lbl');
    if (!badge || !lbl) return;
    const fresh = S.lastFixMs && (Date.now() - S.lastFixMs <= STALE_LBL_MS);
    if (fresh) {
      badge.classList.remove('stale');
      lbl.textContent = 'Live';
    } else {
      badge.classList.add('stale');
      lbl.textContent = '🕗 Tap to refresh';
    }
  }

  // Tear down the foreground location watch (if any) and start fresh.
  // Used by the resume health check when fixes have gone silent. The
  // native foreground service is re-armed by startGPS → it's idempotent.
  // Safe to call when no watch exists; safe to call repeatedly.
  // 4.13.2: and at the same time. Location granted in system settings is
  // seen on a resume that may also find the fix stale, and two restarts
  // side by side each started a watch, leaving one nothing could clear.
  let _restartGPSInFlight = null;
  function restartGPS() {
    if (_restartGPSInFlight) return _restartGPSInFlight;
    _restartGPSInFlight = (async () => {
      const Geo = window.Capacitor?.Plugins?.Geolocation;
      if (Geo && S.geoWatchId != null && Geo.clearWatch) {
        try { await Geo.clearWatch({ id: S.geoWatchId }); }
        catch (e) { console.warn('clearWatch', e); }
        S.geoWatchId = null;
      }
      await startGPS();
    })().finally(() => { _restartGPSInFlight = null; });
    return _restartGPSInFlight;
  }

  function trackBattery() {
    try {
      if (navigator.getBattery) {
        navigator.getBattery().then((b) => {
          const upd = (level) => {
            S.sb.from('keep_members').update({ battery: Math.round(level * 100) })
              .eq('id', S.myId).then(() => {});
          };
          upd(b.level);
          b.addEventListener('levelchange', () => upd(b.level));
        });
      }
    } catch (_) {}
  }

  // ── RENDER (safe — no innerHTML concat of user data) ───────────
  // ── WHERE SOMEONE IS, IN WORDS ─────────────────────────────────
  //
  // Everything here is computed ON THIS DEVICE from data the family
  // already holds. There is deliberately no reverse geocoding: turning
  // coordinates into "Near Bondi Junction" means sending a family
  // member's live position to a third party on every render, which is
  // exactly what this app promises never to happen. A nearest-saved-place
  // reading is less precise and costs nobody anything.

  // Beyond this, "3 km from Home" stops being a useful description of
  // where someone is and becomes a fact about how far away Home is.
  const NEAR_PLACE_MAX_M = 5000;

  /** Decimal degrees — the one format Google Maps, Apple Maps and Waze
   *  all accept pasted into search. 5dp is ~1 m, past which we would be
   *  quoting precision GPS does not have. */
  function formatCoords(lat, lng) {
    return Number(lat).toFixed(5) + ', ' + Number(lng).toFixed(5);
  }

  /** The saved place a position is inside, or null. Inside several, pickPlace
   *  says which; it used to be whichever came first in the list. */
  function placeContaining(lat, lng) {
    return pickPlace((S.places || []).filter(p => distanceM(lat, lng, p.lat, p.lng) <= p.radius_m),
      lat, lng);
  }

  /**
   * Which of several places someone inside all of them is at (4.12.1). The
   * same rule as GeofenceReceiver.pickPlace, which writes last_place_id; the
   * two must agree.
   *
   * 1. A place that wholly contains another candidate gives way to it: a
   *    home inside a town says home, wherever in the home they stand.
   * 2. Of the rest, the one whose centre is nearest as a share of its
   *    radius: a home and a school side by side, overlapping, say whichever
   *    middle they are nearer.
   * 3. No position, or a tie: the smaller place, then the lower id.
   *
   * Rule 2 alone gets nesting wrong: at the edge of a home whose town's
   * centre happens to be close by, the town's share is the smaller.
   */
  function pickPlace(here, lat, lng) {
    const located = typeof lat === 'number' && typeof lng === 'number';
    const encloses = (p) => here.some(q => q !== p && q.radius_m < p.radius_m
      && distanceM(p.lat, p.lng, q.lat, q.lng) + q.radius_m <= p.radius_m);
    let best = null, bestShare = 0;
    for (const p of here) {
      if (encloses(p)) continue;
      const share = located ? distanceM(lat, lng, p.lat, p.lng) / p.radius_m : 0;
      if (!best || share < bestShare || (share === bestShare && (p.radius_m < best.radius_m
          || (p.radius_m === best.radius_m && String(p.id) < String(best.id))))) {
        best = p; bestShare = share;
      }
    }
    return best;
  }

  /** Nearest saved place and how far, or null when there are no places. */
  function nearestPlace(lat, lng) {
    let best = null, bestD = Infinity;
    for (const p of (S.places || [])) {
      const d = distanceM(lat, lng, p.lat, p.lng);
      if (d < bestD) { bestD = d; best = p; }
    }
    return best ? { place: best, metres: bestD } : null;
  }

  function formatDistance(m) {
    if (m < 1000) return Math.round(m / 10) * 10 + ' m';
    return (m / 1000).toFixed(m < 10000 ? 1 : 0) + ' km';
  }

  // How far outside the place last_place_id names a member's position may
  // be before the position wins. The live pin is written from fixes up to
  // ±150 m wide when nothing better is to hand (BREADCRUMB_MAX_ACC_M on the
  // native side), so a pin within that of the edge may just be a fuzzy fix
  // of someone still there. Beyond it, it is not.
  const CHECKED_IN_SLACK_M = 150;

  /**
   * The place a member is checked into, or null.
   *
   * last_place_id, written on arrive and cleared on leave, is the better
   * answer at a boundary, where coordinates can disagree, but it is one
   * write that can be lost: the departure's member update rides the Wi-Fi
   * to cellular handoff at the front door, and its check-in is queued and
   * retried while the update was not. A member then read "At Home" for as
   * long as they were out, while Activity said they had left. So a
   * position clearly outside the place wins.
   *
   * Used for the Family tab line AND for seeding this device's own
   * inside-places at launch. The seed reaches the native geofence state, and
   * a stale Home there swallowed the next homecoming as a duplicate ENTER.
   */
  function checkedInPlace(m) {
    if (!m || !m.last_place_id) return null;
    const p = (S.places || []).find(x => x.id === m.last_place_id);
    if (!p) return null;
    if (typeof m.lat === 'number' && typeof m.lng === 'number'
        && distanceM(m.lat, m.lng, p.lat, p.lng) > p.radius_m + CHECKED_IN_SLACK_M) return null;
    return p;
  }

  /**
   * One line saying where a member is.
   *
   * Order of preference: the place they are checked into, then the
   * nearest saved place if one is close enough to be a landmark, then
   * raw coordinates. Returns '' when there is no position at all, so
   * callers can leave the line out rather than print "unknown".
   */
  function whereIs(m) {
    if (!m || typeof m.lat !== 'number' || typeof m.lng !== 'number') return '';

    const at = checkedInPlace(m);
    if (at) return 'At ' + at.icon + ' ' + at.name;
    // No check-in, but they may still be standing inside a place added
    // since — or one whose arrival was missed.
    const inside = placeContaining(m.lat, m.lng);
    if (inside) return 'At ' + inside.icon + ' ' + inside.name;

    const near = nearestPlace(m.lat, m.lng);
    if (near && near.metres <= NEAR_PLACE_MAX_M) {
      return formatDistance(near.metres) + ' from ' + near.place.icon + ' ' + near.place.name;
    }
    return formatCoords(m.lat, m.lng);
  }

  function renderMembers() {
    // First, and on every render: whether the waiting list shows depends on
    // being an owner, which can change under any member update.
    renderPending();
    renderPlacesIfMembersChanged();
    const host = $('members-list');
    if (!host) return;
    clear(host);
    if (!S.members.length) {
      host.appendChild(el('div', { class: 'empty' }, [
        el('div', { class: 'big', text: '👀' }),
        'No members yet'
      ]));
      return;
    }
    const viewerOwner = amOwner();

    for (const m of S.members) {
      const isMe = m.id === S.myId;
      const paused = isPausedRow(m);
      const bc = m.battery <= 15 ? 'lo' : m.battery <= 40 ? 'md' : 'hi';

      const avWrap = el('div', { class: 'mc-av', text: m.avatar });
      avWrap.appendChild(el('div', { class: 'mc-dot' + (m.online ? '' : ' off') }));

      const nameEl = el('div', { class: 'mc-name' }, [m.name]);
      if (isMe) nameEl.appendChild(el('span', { class: 'mc-you', text: ' (You)' }));

      // Role / type / paused badges next to the name.
      const badges = el('span', { class: 'mc-badges' });
      if (m.role === 'owner') badges.appendChild(el('span', { class: 'mc-badge owner', text: '👑 Owner' }));
      if (m.member_type === 'child') badges.appendChild(el('span', { class: 'mc-badge child', text: '🧒 Child' }));
      if (paused) badges.appendChild(el('span', { class: 'mc-badge paused', text: '⏸ Paused' }));
      if (badges.childNodes.length) nameEl.appendChild(badges);

      // Status line. Paused takes visible priority over a stale pin so it
      // never reads as an emergency; SOS still wins over everything.
      const statusText = m.sos ? '🆘 SOS ALERT!'
        : paused ? ('⏸ Location paused' + (m.paused_until ? ' · resumes ' + pauseClock(m.paused_until) : ''))
        : (m.status || '');

      // Where they are, under the status line. Suppressed while paused —
      // the member deliberately went dark, and their last known position
      // is exactly what they chose to stop sharing. Suppressed on SOS
      // too, because the status line is already shouting and the
      // navigable position belongs on the SOS activity entry.
      // Driving, riding or walking (4.13.0; motionOf says nothing during a
      // pause or an SOS), on its own line above the where line: one line for
      // both was cut short on a phone. Greyed once their phone has gone
      // quiet. While they are moving, the where line drops its "At".
      const mo = motionOf(m);
      const whereText = (paused || m.sos) ? '' : (mo && !mo.stale) ? whereMoving(m) : whereIs(m);

      const main = el('div', { class: 'mc-main' }, [
        nameEl,
        el('div', { class: 'mc-st', text: statusText }),
        mo ? el('div', { class: 'mc-where mc-move' + (mo.stale ? ' quiet' : ''), text: motionText(m, mo) }) : null,
        whereText ? el('div', { class: 'mc-where', text: '📍 ' + whereText }) : null,
        // What being a child means, on the child's own card: the limits,
        // and the one thing that is always theirs to do.
        (isMe && m.member_type === 'child')
          ? el('div', { class: 'mc-note', text: 'As a child you can’t pause or leave. You can always disconnect this device in Settings, and your family will see that you did.' })
          : null
      ]);

      // Hide battery/last-seen while paused — the member deliberately went
      // dark; showing a fresh clock there would undercut the paused signal.
      const meta = el('div', { class: 'mc-meta' }, paused ? [] : [
        el('div', { class: 'batt ' + bc, text: '🔋 ' + m.battery + '%' }),
        el('div', { class: 'mc-ago', text: timeAgo(m.last_seen) })
      ]);

      // Pencil to edit name + avatar. Your own row always; anyone else only
      // for an owner (the server enforces the same rule). Its own data-action
      // means a tap edits rather than focuses the card.
      if (isMe || viewerOwner) {
        meta.appendChild(el('button', {
          class: 'mc-edit',
          dataset: { action: 'open-profile-edit', id: m.id },
          text: '✏️',
          'aria-label': isMe ? 'Edit my profile' : 'Edit ' + m.name
        }));
      }

      const card = el('div', {
        class: 'mc' + (m.sos ? ' sos-c' : '') + (isMe ? ' me-c' : '') + (paused ? ' paused-c' : ''),
        dataset: { action: 'focus-member', id: m.id }
      }, [avWrap, main, meta]);

      // Management actions on OTHER members — OWNER ONLY. Owners are the
      // family admins: they set adult/child, promote/demote owners, and
      // remove members. Non-owners see no management controls. Never on
      // your own row.
      if (!isMe && viewerOwner) {
        const acts = el('div', { class: 'mc-actions' }, [
          el('button', {
            class: 'mc-act',
            dataset: { action: 'set-member-type', id: m.id, type: m.member_type === 'child' ? 'adult' : 'child' },
            text: m.member_type === 'child' ? 'Mark adult' : 'Mark child'
          }),
          // Not offered for a child (4.11.1): an owner must be an adult, and
          // from v18 the server refuses it (child_cannot_be_owner).
          (m.role === 'owner' || m.member_type !== 'child')
            ? el('button', {
                class: 'mc-act',
                dataset: { action: 'set-member-role', id: m.id, role: m.role === 'owner' ? 'member' : 'owner' },
                text: m.role === 'owner' ? 'Remove owner' : 'Make owner'
              })
            : null,
          // v17. Never on another owner's row: a code goes to whoever makes
          // it, so it would hand one owner another's account (the server
          // refuses it too — cannot_reset_owner).
          (S.schemaVersion >= SCHEMA_WITH_V17_ACCOUNTS && m.role !== 'owner' && m.approved !== false)
            ? el('button', { class: 'mc-act', dataset: { action: 'issue-reset', id: m.id }, text: 'Reset password' })
            : null,
          el('button', {
            class: 'mc-act danger',
            dataset: { action: 'remove-member', id: m.id, name: m.name },
            text: 'Remove'
          }),
          // v17. A child's account is the family's to manage, asked or not;
          // never an adult's (delete_child_account refuses: not_child).
          // 4.11.1: not from v18, where Remove deletes the account itself
          // ("leaving deletes you"); two buttons doing one thing only asked
          // which was worse. A child's own request still has its button in
          // the requests list.
          (S.schemaVersion >= SCHEMA_WITH_V17_ACCOUNTS && S.schemaVersion < SCHEMA_WITH_LEAVE_DELETES
            && m.member_type === 'child')
            ? el('button', { class: 'mc-act danger', dataset: { action: 'delete-child', id: m.id }, text: 'Delete account' })
            : null
        ]);
        card.appendChild(acts);
      }

      host.appendChild(card);
    }

    // Sync the notification mute toggle's checked state from the
    // current member row. Default TRUE (notifications on) matches the
    // schema default — but we read the row to handle the user having
    // toggled it before.
    const toggle = $('notify-toggle');
    if (toggle) {
      const me = myMember();
      toggle.checked = !me || me.notify_on_checkin !== false;
    }

    // Owner-only Invite button in the header; adult-only self-pause block.
    const invBtn = $('invite-btn');
    if (invBtn) invBtn.style.display = viewerOwner ? '' : 'none';
    renderPauseBlock();
    renderFamilyNameSetting();
    // Whether Leave is offered depends on member_type and on how many
    // owners are left, both of which this render already reflects.
    renderLeaveKeep();
  }

  // ── FAMILY NAME (owner only) ───────────────────────────────────
  // A rename of the keep. `keeps` has no client UPDATE policy, so this
  // goes through the owner-gated rename_keep RPC. The whole Settings block
  // is hidden for non-owners (like the Invite button), and the pencil
  // swaps the resting row for an inline field in place.
  // True while the owner has the rename field open. renderMembers runs this
  // on every member update — every family member's pin, every few seconds —
  // and it used to close the field each time, so a new name could vanish
  // mid-typing within seconds of starting.
  let _familyNameEditing = false;

  function renderFamilyNameSetting() {
    const block = $('family-name-block');
    if (!block) return;
    if (!amOwner()) { block.style.display = 'none'; _familyNameEditing = false; return; }
    block.style.display = '';
    const val = $('family-name-val');
    if (val) val.textContent = S.keepName || '—';
    if (!_familyNameEditing) showFamilyNameEdit(false);
  }

  function showFamilyNameEdit(editing) {
    const view = $('family-name-view');
    const edit = $('family-name-edit');
    if (view) view.style.display = editing ? 'none' : '';
    if (edit) edit.style.display = editing ? '' : 'none';
  }

  function editFamilyName() {
    const input = $('family-name-input');
    if (input) input.value = S.keepName || '';
    _familyNameEditing = true;
    showFamilyNameEdit(true);
    if (input) setTimeout(() => input.focus(), 50);
  }

  function cancelFamilyName() { _familyNameEditing = false; showFamilyNameEdit(false); }

  async function saveFamilyName() {
    const input = $('family-name-input');
    const name = (input ? input.value : '').trim();
    if (!name) { toast('Please enter a family name', 'err'); return; }
    const btn = $('family-name-save');
    if (btn) btn.disabled = true;
    try {
      const { data, error } = await S.sb.rpc('rename_keep', { p_keep_id: S.keepId, p_name: name });
      if (error) throw error;
      const row = Array.isArray(data) ? data[0] : data;
      S.keepName = (row && row.keep_name) || name;
      const sub = $('hdr-sub'); if (sub) sub.textContent = S.keepName;
      const val = $('family-name-val'); if (val) val.textContent = S.keepName;
      _familyNameEditing = false;
      showFamilyNameEdit(false);
      toast('✅ Family name updated', 'ok');
    } catch (e) {
      toast(mapRpcError(e), 'err');
    } finally { if (btn) btn.disabled = false; }
  }

  // ── PROFILE EDIT (own row always; owner on any row) ────────────
  // Edit a member's display name + avatar via the owner-or-self
  // update_member_profile RPC. Reuses the bottom-sheet + avatar-picker
  // pattern; the picker seeds S.selAv to the current avatar and reuses the
  // existing `pick-avatar` action (scoped to its own .av-row).
  function openProfileEditor(t) {
    const id = t.dataset.id;
    const m = S.members.find(x => x.id === id);
    if (!m) return;
    S.profileEdit = { memberId: id };
    S.selAv = m.avatar;

    const title = $('pf-title');
    if (title) title.textContent = (id === S.myId) ? 'Edit my profile' : 'Edit ' + m.name + '’s profile';
    const nameIn = $('pf-name');
    if (nameIn) { nameIn.value = m.name; setTimeout(() => nameIn.focus(), 250); }

    const host = $('pf-avs');
    if (host) {
      clear(host);
      AVATARS.forEach(a => host.appendChild(el('div', {
        class: 'av' + (a === m.avatar ? ' on' : ''),
        dataset: { action: 'pick-avatar', avatar: a },
        text: a
      })));
    }

    closeDrawer();
    const sheet = $('profile-sheet');
    const scrim = $('profile-scrim');
    showSheet(sheet);
    if (scrim) scrim.classList.add('on');
    document.body.classList.add('sheet-open');
  }

  function cancelProfile() {
    const sheet = $('profile-sheet');
    const scrim = $('profile-scrim');
    if (sheet) sheet.classList.remove('open', 'half', 'full');
    if (scrim) scrim.classList.remove('on');
    document.body.classList.remove('sheet-open');
    S.profileEdit = null;
  }

  async function saveProfile() {
    const edit = S.profileEdit;
    if (!edit) return;
    const nameIn = $('pf-name');
    const name = (nameIn ? nameIn.value : '').trim();
    if (!name) { toast('Please enter a display name', 'err'); return; }
    const avatar = S.selAv;
    const btn = $('pf-save');
    if (btn) btn.disabled = true;
    try {
      const { error } = await S.sb.rpc('update_member_profile', {
        p_member_id: edit.memberId, p_name: name, p_avatar: avatar
      });
      if (error) throw error;
      // Optimistic local patch — the realtime channel also fires an UPDATE,
      // but we don't want a visual wait for it.
      const m = S.members.find(x => x.id === edit.memberId);
      if (m) { m.name = name; m.avatar = avatar; }
      cancelProfile();
      renderMembers();
      renderPins();
      drawMap();
      toast('✅ Profile updated', 'ok');
    } catch (e) {
      toast(mapRpcError(e), 'err');
    } finally { if (btn) btn.disabled = false; }
  }

  // Self-pause block (Family → Settings). Visible only to adults — a child
  // can't self-pause (also enforced server-side; the UI hide is just to
  // avoid offering a control that would be rejected). Reflects the current
  // paused state with an early-resume button.
  function renderPauseBlock() {
    const block = $('pause-block');
    if (!block) return;
    const me = myMember();
    const isChild = !!me && me.member_type === 'child';
    if (!me || isChild) { block.style.display = 'none'; return; }
    block.style.display = '';

    const paused = isPausedRow(me);
    const opts = $('pause-opts');
    const status = $('pause-status');
    if (opts) opts.style.display = paused ? 'none' : '';
    if (!status) return;
    clear(status);
    if (paused) {
      status.className = 'pause-status on';
      status.appendChild(el('span', { text: '⏸ Paused · resumes ' + pauseClock(me.paused_until) + ' ' }));
      status.appendChild(el('button', {
        class: 'pause-resume', dataset: { action: 'resume-me' }, text: 'Resume now'
      }));
    } else {
      status.className = 'pause-status';
      status.textContent = '';
    }
  }

  async function toggleNotify(t) {
    if (!S.myId) return;
    const next = !!t.checked;
    try {
      const { error } = await S.sb.from('keep_members')
        .update({ notify_on_checkin: next }).eq('id', S.myId);
      if (error) throw error;
      // Optimistic local state — the realtime channel will also fire
      // an UPDATE, but we don't want a visual flicker waiting for it.
      const me = S.members.find(x => x.id === S.myId);
      if (me) me.notify_on_checkin = next;
      // The place rows say "All notifications are off" from this switch.
      renderPlacesIfMembersChanged();
      toast(next ? '🔔 Notifications on' : '🔕 Notifications muted', 'ok');
    } catch (e) {
      toast('Could not update notifications: ' + e.message, 'err');
      t.checked = !next; // rollback
    }
  }

  /**
   * Open the phone's navigation app at a position.
   *
   * `geo:` is the Android intent that lets the user pick their own nav
   * app, so it is tried first and is what a family member on Android
   * gets. It does nothing on desktop and in some WebViews, so a Google
   * Maps URL is the fallback — universal, and the same coordinates.
   *
   * Both are plain coordinates in a URL the user's own app resolves.
   * Nothing is sent anywhere by us.
   */
  function sosNavigate(t) {
    const lat = Number(t.dataset.lat), lng = Number(t.dataset.lng);
    if (!isFinite(lat) || !isFinite(lng)) return;
    const label = encodeURIComponent('SOS');
    const webUrl = 'https://www.google.com/maps/search/?api=1&query=' + lat + ',' + lng;
    if (isNative()) {
      try {
        // ?q= makes the pin land exactly here rather than centring
        // loosely, which matters when someone is following it.
        window.location.href = 'geo:' + lat + ',' + lng + '?q=' + lat + ',' + lng + '(' + label + ')';
        return;
      } catch (_) { /* fall through to the URL */ }
    }
    window.open(webUrl, '_blank', 'noopener');
  }

  async function sosCopy(t) {
    const coords = t.dataset.coords || '';
    if (!coords) return;
    try {
      await navigator.clipboard.writeText(coords);
      toast('📋 ' + coords + ' copied', 'ok');
    } catch (_) {
      // Clipboard is permission-gated and absent over plain http. Select
      // the text instead so it can still be copied by hand — better than
      // a dead button in an emergency.
      try {
        const r = document.createRange();
        r.selectNodeContents(t);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(r);
        toast('Select and copy the coordinates', 'err');
      } catch (_) {}
    }
  }

  function renderCheckins() {
    const host = $('ci-feed');
    if (!host) return;
    clear(host);
    if (!S.checkins.length) {
      host.appendChild(el('div', { class: 'empty' }, [
        el('div', { class: 'big', text: '📭' }),
        'No activity yet'
      ]));
      return;
    }
    for (const c of S.checkins) {
      const type = (c.type || 'manual').toLowerCase();
      const body = el('div', {}, [
        el('div', { class: 'ci-nm', text: c.member_name }),
        el('div', { class: 'ci-pl', text: c.place }),
        el('span', { class: 'ci-badge ' + type, text: type.charAt(0).toUpperCase() + type.slice(1) }),
        el('div', { class: 'ci-tm', text: formatActivityTime(c.created_at) })
      ]);

      // An SOS that carries a position gets a navigable one. Whoever
      // reads this needs to GET THERE, and the two things that actually
      // achieve that are opening a nav app and pasting coordinates into
      // one — so offer both rather than making them retype anything.
      //
      // Rows written before v13 have no lat/lng; absence is normal and
      // the block is simply left out.
      if (type === 'sos' && typeof c.lat === 'number' && typeof c.lng === 'number') {
        const coords = formatCoords(c.lat, c.lng);
        // Where it happened, in the same words the Family tab uses, so
        // "1.2 km from Home" reads consistently across the app.
        const near = nearestPlace(c.lat, c.lng);
        const hint = near && near.metres <= NEAR_PLACE_MAX_M
          ? formatDistance(near.metres) + ' from ' + near.place.icon + ' ' + near.place.name
          : '';

        body.appendChild(el('div', { class: 'ci-loc' }, [
          hint ? el('div', { class: 'ci-loc-hint', text: hint }) : null,
          el('div', { class: 'ci-coords' }, [
            el('button', {
              class: 'ci-nav',
              dataset: { action: 'sos-navigate', lat: String(c.lat), lng: String(c.lng) },
              text: '🧭 Directions'
            }),
            el('button', {
              class: 'ci-copy',
              dataset: { action: 'sos-copy', coords: coords },
              title: 'Copy coordinates',
              text: coords
            })
          ])
        ]));
      }

      host.appendChild(el('div', { class: 'ci-item' }, [
        el('div', { class: 'ci-av', text: c.member_avatar }),
        body
      ]));
    }
  }

  // ── HISTORY TIMELINE ───────────────────────────────────────────
  // Per-member, per-day journal for the past week: stays at saved
  // places (reconstructed from arrived/left check-in pairs — breadcrumbs
  // are suppressed inside places, so check-ins are the only stay signal)
  // interleaved with trips (segmentTrips over that day's breadcrumbs).
  // Loaded on demand when the tab opens — nothing here runs otherwise.
  const HISTORY_DAYS = 7;
  // How many arrived/left rows before a day are replayed to find the places
  // the member woke up inside. A place whose last row is older than this is
  // not shown as a stay from midnight.
  const HISTORY_PRIOR_ROWS = 30;
  const TRIP_MIN_M = 120;        // shorter than this is GPS noise, not a trip
  // There is deliberately no "the trip must have gone somewhere" test.
  //
  // 4.8.5 required the furthest point to be 120 m from the trip's first, to
  // catch drift whose summed path grows while its distance from the start
  // does not. It was measured against the residual phantoms this build can
  // still produce and caught NONE of them — their spans were 159, 359 and
  // 393 m, all clear of the bar. So it bought nothing measurable, while
  // hiding any real out-and-back under 240 m of path: a walk to the postbox.
  //
  // That is the third filter of this shape. The other two each deleted a real
  // trip. TRIP_MIN_M below is the one distance test that has earned its
  // place; drift is now stopped where it is written, not where it is drawn.
  // A leg implying more than this is one bad fix, not travel — ~324 km/h,
  // above every road and nearly every railway. Set high on purpose: the read
  // side cannot see accuracy, so it must only reject the unarguable.
  const MAX_LEG_SPEED_MS = 90;
  // Floor on a leg's elapsed time, so a one-second gap between two fixes
  // cannot manufacture an implied speed out of ordinary jitter.
  const MIN_LEG_DT_S = 2;
  // A stored speed is only believed when the path around that point can
  // support it — and the test has to be a RATIO, not a floor. Drift produces
  // apparent motion of its own: the fuzzy fixes hop tens of metres between
  // samples, so the breadcrumbs either side of a bad reading are not still,
  // and an absolute threshold never fires. What gives the reading away is
  // the disagreement — the "top 139 km/h" spike sat on a path moving at
  // 1.4 m/s. Only a speed that is itself claiming a DRIVE is ever
  // questioned, and then only if the path around it is more than this factor
  // slower; generous on purpose, because a fix caught pulling away from a
  // red light legitimately outruns the leg that spanned the wait. Rows like
  // that are already stored, so the native speed-trust gate cannot repair
  // them retroactively; this can.
  const SPEED_CORROB_MULT = 4;

  // There is deliberately NO doorstep-drift filter here any more.
  //
  // 4.8.5 had one: a trip under TRIP_GAP_MS that began and ended near the
  // same saved place, and never got beyond its padded radius, was treated as
  // jitter. It deleted two REAL trips in two days — a 7-minute drive to a
  // saved place and back, and a 10-minute errand from a park to the shops —
  // because "left somewhere and came back" is what an errand IS, and the pad
  // it allowed on top of an arbitrary place radius swallowed whole outings
  // near large places.
  //
  // It is not needed any more either. The phantom it was written for cannot
  // be CREATED now: a stationary phone's fuzzy fixes are rejected by the
  // stillness gate in LocationUpdateReceiver before they are ever written.
  // This was only ever defence-in-depth for rows the pre-4.8.5 build had
  // already stored, and those age out on the 7-day sweep.
  //
  // The trade is deliberate: a phantom is visible and someone reports it; a
  // silently deleted real trip is neither, and we had two.

  /** The one definition of a trip worth showing. Used by the timeline, the
   *  map trail and the trail pill via tripsFrom(). */
  function isRealTrip(t) {
    return !!t && t.distM >= TRIP_MIN_M;
  }
  // Trip classing from GPS speed (per-fix when the breadcrumbs carry
  // it, trip distance/time otherwise). Three bands: walk, ride, drive.
  // "Ride" covers bikes AND runners — speed alone can't split those.
  // A drive needs a sustained ~29 km/h or a ~45 km/h peak: city bikes
  // rarely exceed 45 even downhill, while cars routinely do between
  // lights, so the peak does the discriminating on stop-start urban
  // trips. Known tradeoff: a car crawling in heavy traffic end-to-end
  // can read as a ride.
  const DRIVE_AVG_MS = 8;     // ~29 km/h sustained
  const DRIVE_MAX_MS = 12.5;  // ~45 km/h peak
  const RIDE_AVG_MS  = 2.2;   // ~8 km/h sustained — above brisk-walk pace
  // On foot at a drive's start or end (splitWalkLegs): every point no faster
  // than a brisk walk, for at least this long. Shorter is getting out of the
  // car.
  const WALK_MAX_MS = 2.5;    // ~9 km/h
  const WALK_LEG_MIN_MS = 2 * 60 * 1000;

  function tlDayStart(offset) {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - offset);
    return d;
  }

  function tlDayLabel(offset) {
    if (offset === 0) return 'Today';
    if (offset === 1) return 'Yday';
    return tlDayStart(offset).toLocaleDateString([], { weekday: 'short' });
  }

  function formatClock(ms) {
    return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  function formatDur(ms) {
    const m = Math.round(ms / 60000);
    if (m < 1) return '<1 min';
    if (m < 60) return m + ' min';
    const h = Math.floor(m / 60);
    return h + 'h' + (m % 60 ? ' ' + (m % 60) + 'm' : '');
  }

  function formatDist(m) {
    return m < 1000 ? Math.round(m) + ' m' : (m / 1000).toFixed(1) + ' km';
  }

  function initTimeline() {
    if (!S.keepId) return;
    if (!S.tlMemberId || !S.members.some(m => m.id === S.tlMemberId)) {
      S.tlMemberId = S.myId;
    }
    renderTlMembers();
    renderTlDays();
    loadTimeline();
  }

  function renderTlMembers() {
    const host = $('tl-members');
    if (!host) return;
    clear(host);
    for (const m of S.members) {
      host.appendChild(el('button', {
        class: 'tl-chip' + (m.id === S.tlMemberId ? ' on' : ''),
        dataset: { action: 'tl-member', id: m.id },
        text: m.avatar + ' ' + (m.id === S.myId ? 'You' : m.name)
      }));
    }
  }

  function renderTlDays() {
    const host = $('tl-days');
    if (!host) return;
    clear(host);
    // Newest on the right, like a calendar strip read left → right.
    for (let off = HISTORY_DAYS - 1; off >= 0; off--) {
      host.appendChild(el('button', {
        class: 'tl-day' + (off === S.tlDayOffset ? ' on' : ''),
        dataset: { action: 'tl-day', off: off },
        text: tlDayLabel(off)
      }));
    }
  }

  // Fetch ALL location_history rows for a member in [startIso, endIso),
  // chronological, paging past PostgREST's per-request row cap. A single
  // .limit()/.range() truncated an active driving day: breadcrumbs land
  // roughly every 15 m of travel, so ~2000 rows ≈ 30 km — which silently
  // cut long drives short and dropped later trips entirely (e.g. the drive
  // home), while the arrival check-in (a separate query) still showed.
  async function fetchHistoryPaged(memberId, startIso, endIso, cols) {
    const PAGE = 1000;
    const all = [];
    let from = 0;
    // Advance by the number of rows actually returned (not by PAGE) and
    // stop only on an EMPTY page. That way a project-side PostgREST
    // max-rows cap smaller than PAGE can't make us skip rows or stop early
    // — we just take smaller pages and keep going until there's nothing
    // left. The safety cap bounds a pathological loop.
    while (from < 200000) {
      const { data, error } = await S.sb.from('location_history')
        .select(cols)
        .eq('keep_id', S.keepId).eq('member_id', memberId)
        .gte('recorded_at', startIso).lt('recorded_at', endIso)
        .order('recorded_at', { ascending: true })
        .range(from, from + PAGE - 1);
      if (error) return { data: all, error };
      if (!data || data.length === 0) break;   // no more rows
      for (const r of data) all.push(r);
      from += data.length;
    }
    return { data: all, error: null };
  }

  async function loadTimeline() {
    const host = $('tl-feed');
    const mid = S.tlMemberId;
    if (!host || !mid || !S.keepId) return;
    clear(host);
    host.appendChild(el('div', { class: 'note', text: 'Loading…' }));

    const dayStart = tlDayStart(S.tlDayOffset);
    const dayEndMs = dayStart.getTime() + 24 * 3600 * 1000;
    const startIso = dayStart.toISOString();
    const endIso = new Date(dayEndMs).toISOString();
    try {
      const [pts, cis, prior] = await Promise.all([
        // All of the day's breadcrumbs (paged) — never truncate a drive.
        fetchHistoryPaged(mid, startIso, endIso, 'lat,lng,speed,recorded_at'),
        S.sb.from('checkins')
          .select('type,place,place_id,created_at')
          .eq('keep_id', S.keepId).eq('member_id', mid)
          .gte('created_at', startIso).lt('created_at', endIso)
          .order('created_at', { ascending: true }).limit(200),
        // The check-ins before the day tell us which places the member
        // woke up inside. Without them, a day spent entirely at home (no
        // transitions) would render empty. Several, not the last one, since
        // 4.12.1: someone can be inside two overlapping places at midnight.
        S.sb.from('checkins')
          .select('type,place,place_id,created_at')
          .eq('keep_id', S.keepId).eq('member_id', mid)
          .in('type', ['arrived', 'left'])
          .lt('created_at', startIso)
          .order('created_at', { ascending: false }).limit(HISTORY_PRIOR_ROWS)
      ]);
      if (pts.error || cis.error || prior.error) {
        console.warn('loadTimeline', pts.error || cis.error || prior.error);
        clear(host);
        host.appendChild(el('div', { class: 'note', text: 'Could not load history.' }));
        return;
      }
      // Guard against a stale response landing after the user has
      // already switched member or day.
      if (mid !== S.tlMemberId || dayStart.getTime() !== tlDayStart(S.tlDayOffset).getTime()) return;
      const entries = buildTimeline(
        pts.data || [], cis.data || [], (prior.data || []).slice().reverse(),
        dayStart.getTime(), dayEndMs
      );
      renderTimeline(entries);
    } catch (e) {
      console.warn('loadTimeline', e);
    }
  }

  // Leg speeds between consecutive breadcrumbs. They are both the teleport
  // test and the corroboration for the stored speed column, and tripStats
  // and splitWalkLegs read them from here so they cannot disagree.
  function legSpeeds(trip) {
    const legM = new Array(trip.length).fill(0);
    const legMs = new Array(trip.length).fill(0);
    const legOk = new Array(trip.length).fill(true);
    for (let i = 1; i < trip.length; i++) {
      legM[i] = distanceM(trip[i - 1].lat, trip[i - 1].lng, trip[i].lat, trip[i].lng);
      const dt = Math.max(MIN_LEG_DT_S,
        (new Date(trip[i].recorded_at).getTime()
          - new Date(trip[i - 1].recorded_at).getTime()) / 1000);
      legMs[i] = legM[i] / dt;
      // A leg nothing on the ground could have travelled is one bad fix, not
      // five kilometres of driving. It contributes neither distance nor a
      // top speed.
      if (legMs[i] > MAX_LEG_SPEED_MS) legOk[i] = false;
    }
    return { legM, legMs, legOk };
  }

  // Point i's stored GPS speed if the path around it can support it, else
  // null. max() of the two adjacent legs, not min(): the first fix after
  // pulling away from a stop has a backward leg spanning the whole stop,
  // which reads slow — its forward leg is the honest one. Only a point with
  // BOTH neighbours stationary is distrusted.
  function trustedSpeed(trip, i, legMs, legOk) {
    const sp = trip[i].speed;
    if (typeof sp !== 'number' || sp < 0 || sp > MAX_LEG_SPEED_MS) return null;
    const back = (i >= 1 && legOk[i]) ? legMs[i] : 0;
    const fwd = (i + 1 < trip.length && legOk[i + 1]) ? legMs[i + 1] : 0;
    const around = Math.max(back, fwd);
    if (sp > Math.max(DRIVE_MAX_MS, around * SPEED_CORROB_MULT)) return null;
    return sp;
  }

  // Distance / duration / speed stats for one breadcrumb trip.
  function tripStats(trip) {
    if (!trip || trip.length < 2) return null;
    const { legM, legMs, legOk } = legSpeeds(trip);
    let distM = 0;
    for (let i = 1; i < trip.length; i++) if (legOk[i]) distM += legM[i];
    let maxSp = 0, spSum = 0, spN = 0;
    for (let i = 0; i < trip.length; i++) {
      const sp = trustedSpeed(trip, i, legMs, legOk);
      if (sp == null) continue;
      maxSp = Math.max(maxSp, sp);
      spSum += sp; spN++;
    }
    const startMs = new Date(trip[0].recorded_at).getTime();
    const endMs = new Date(trip[trip.length - 1].recorded_at).getTime();
    const durMs = Math.max(0, endMs - startMs);
    const avgSp = spN ? spSum / spN : (durMs > 0 ? distM / (durMs / 1000) : 0);
    const mode = (avgSp >= DRIVE_AVG_MS || maxSp >= DRIVE_MAX_MS) ? 'drive'
               : (avgSp >= RIDE_AVG_MS) ? 'ride'
               : 'walk';
    return {
      kind: 'trip', startMs, endMs, durMs, distM, maxSp, mode,
      pts: trip
    };
  }

  // A drive that starts or ends on foot comes back as a walk and a drive,
  // not one Drive across both (owner report 2026-11-01: someone drove
  // somewhere, got out and walked on, and History said Drive for all of it).
  //
  // Only at the ENDS. A slow stretch between two fast ones stays part of the
  // drive: speed cannot tell a car in a queue from a person walking, and a
  // walk in the middle of a drive with no stop long enough for segmentTrips
  // to split on is the queue far more often than not. Only a drive is split,
  // too, because a ride's speeds overlap a walk's and a split there would be
  // a guess. The known limit is a car crawling for WALK_LEG_MIN_MS at the
  // very start or end, such as a queue out of a car park: it reads as a walk.
  //
  // This labels and never hides. Each piece has to pass isRealTrip on its
  // own or nothing is split, and the point at a change belongs to both
  // pieces, so every point and every metre of the trip is still on the map
  // and in the list. Hiding is what the three removed 4.8.5 filters did.
  function splitWalkLegs(trip) {
    const whole = tripStats(trip);
    if (!whole || whole.mode !== 'drive') return [trip];
    const n = trip.length;
    const { legMs, legOk } = legSpeeds(trip);
    // On foot when everything known about the point's pace says so: its GPS
    // speed if that is believed, else both legs either side of it.
    const onFoot = (i) => {
      const sp = trustedSpeed(trip, i, legMs, legOk);
      if (sp != null) return sp <= WALK_MAX_MS;
      const back = (i >= 1 && legOk[i]) ? legMs[i] : 0;
      const fwd = (i + 1 < n && legOk[i + 1]) ? legMs[i + 1] : 0;
      return Math.max(back, fwd) <= WALK_MAX_MS;
    };
    let first = 0;
    while (first < n && onFoot(first)) first++;
    if (first >= n) return [trip];
    let last = n - 1;
    while (last > first && onFoot(last)) last--;
    const isWalk = (pts) => {
      const t = pts.length >= 3 ? tripStats(pts) : null;
      return !!t && t.mode === 'walk' && t.durMs >= WALK_LEG_MIN_MS && isRealTrip(t);
    };
    const lead = first > 0 && isWalk(trip.slice(0, first)) ? trip.slice(0, first) : null;
    const tail = last < n - 1 && isWalk(trip.slice(last + 1)) ? trip.slice(last + 1) : null;
    if (!lead && !tail) return [trip];
    // The stretch between the last point on foot and the first in the car is
    // the drive's: that is where they got in, or pulled up and got out.
    const drive = trip.slice(lead ? first - 1 : 0, tail ? last + 2 : n);
    const d = tripStats(drive);
    if (!d || d.mode !== 'drive' || !isRealTrip(d)) return [trip];
    return [lead, drive, tail].filter(Boolean);
  }

  // ── WHAT SOMEONE IS DOING NOW (4.13.0) ─────────────────────────
  //
  // Driving, riding or walking: the badge on a member's pin, the fading tail
  // behind it, and the first line of their Family card.
  //
  // Worked out from their breadcrumbs, never from the Physical activity
  // permission. The privacy page promises that never leaves the phone, and a
  // member who said no to it has to read the same as one who said yes.
  // Breadcrumbs carry the verdict that matters anyway: LocationUpdateReceiver
  // writes none while the phone is still, none inside a saved place and none
  // from a fix too rough to trust, so a phone still writing them has decided
  // it is moving. A pin says only that the phone is alive. A still one writes
  // it every minute, drift and all, which is why nothing here measures
  // movement from one pin to the next.
  //
  // The label is History's (tripsFrom), from the trip ending at the newest
  // breadcrumb. So the pin never says Walking for what History will call a
  // Drive, a trip too short for History shows nothing, and a car crawling in
  // traffic stays a drive, because a trip is labelled from all of it.
  //
  // Breadcrumbs are not on the main realtime channel (subscribeTrail says
  // why), so they are read: for the family when the member list loads, then
  // for one member when their pin says something may have changed (notePin).
  //
  // Known limit: nothing is written inside a saved place, so nothing shows
  // while someone crosses one (a town saved as a place, say) until they leave.

  // Moving means a breadcrumb within this of their last sign of life, and
  // live means a sign of life within this of now. Longer than saver mode's
  // two minutes between pins, the slowest any phone reports while moving.
  const MOTION_FRESH_MS = 3 * 60 * 1000;
  // How far back the first read goes from their last sign of life, and how
  // much is kept. A trip that began before it shows no "for N min".
  const MOTION_WINDOW_MS = 30 * 60 * 1000;
  // At most one read per member this often while they are moving.
  const MOTION_READ_MS = 20 * 1000;
  // The tail behind a moving pin: the last two minutes, drawn no longer than
  // MOTION_TAIL_PX. Two minutes of driving is a third of the screen at street
  // zoom and reads as a route; capped, a walker's tail is still the shorter.
  const MOTION_TAIL_MS = 2 * 60 * 1000;
  const MOTION_TAIL_PX = 130;
  // The first stretch is under the 42 px pin, so the fade starts at its edge.
  const MOTION_TAIL_HIDDEN_PX = 21;
  // One read's ceiling: half an hour of someone driving.
  const MOTION_READ_ROWS = 1500;
  // How long a walk at the end of a drive must last before the pin says
  // Walking. History splits off two minutes on foot (WALK_LEG_MIN_MS), but
  // that is at the end of a FINISHED trip. Live, the end is now, and by speed
  // alone two minutes in a traffic jam is a walk. A pin that says Driving a
  // few minutes into a walk from the car park is late; one that says Walking
  // in a jam is wrong. Known limit: a jam this long at walking pace all the
  // way through still reads as a walk.
  const MOTION_WALK_AFTER_DRIVE_MS = 5 * 60 * 1000;
  // History's icons, so the pin and the timeline say the same thing.
  const MOTION_WORDS = { drive: ['🚗', 'Driving'], ride: ['🚴', 'Riding'], walk: ['🚶', 'Walking'] };

  /**
   * What someone was doing at their last sign of life, or null.
   *
   * `pts` are their recent breadcrumbs, oldest first. `pin` is { ms, inPlace }:
   * when their pin was written and whether it is inside a saved place. The
   * answer is { mode, startMs, aliveMs, stale }; `stale` when that sign of
   * life is older than MOTION_FRESH_MS, so the family is told what the phone
   * was last doing, not what it is doing.
   *
   * A pin inside a saved place and newer than every breadcrumb has stopped
   * there. Nothing is written inside a place, so it is the pin that says so,
   * at once, rather than the breadcrumbs going quiet three minutes later.
   */
  function motionFrom(pts, pin, nowMs) {
    if (!pts || !pts.length) return null;
    const newestMs = Date.parse(pts[pts.length - 1].recorded_at);
    if (!isFinite(newestMs)) return null;
    const pinMs = pin && isFinite(pin.ms) ? pin.ms : -Infinity;
    const aliveMs = Math.max(newestMs, pinMs);
    if (aliveMs - newestMs > MOTION_FRESH_MS) return null;
    if (pin && pin.inPlace && pinMs > newestMs) return null;
    const trips = tripsFrom(pts);
    let cur = trips[trips.length - 1];
    if (!cur || cur.endMs !== newestMs) return null;
    // A walk split off the drive it ends (the two share a point), still
    // shorter than MOTION_WALK_AFTER_DRIVE_MS, is still the drive.
    const prev = trips[trips.length - 2];
    if (cur.mode === 'walk' && prev && prev.mode === 'drive' && prev.endMs === cur.startMs
        && cur.durMs < MOTION_WALK_AFTER_DRIVE_MS) cur = prev;
    return { mode: cur.mode, startMs: cur.startMs, aliveMs, stale: nowMs - aliveMs > MOTION_FRESH_MS };
  }

  // Per member: the breadcrumbs read so far (a new array on every change,
  // because tripsFrom memoises on the array), from when they are complete,
  // and where and when the last read was.
  const _motion = new Map();

  function motionSlot(id) {
    let s = _motion.get(id);
    if (!s) {
      s = { pts: [], fromMs: NaN, readMs: 0, readSeenMs: 0, readLat: null, readLng: null, busy: false };
      _motion.set(id, s);
    }
    return s;
  }

  /** Adds breadcrumb rows to a member's slot; true if any was new. */
  function addMotionPoints(id, rows) {
    const s = motionSlot(id);
    const have = new Set(s.pts.map(p => Date.parse(p.recorded_at)));
    const fresh = [];
    for (const r of (rows || [])) {
      if (!r || typeof r.lat !== 'number' || typeof r.lng !== 'number') continue;
      const t = Date.parse(r.recorded_at);
      if (!isFinite(t) || have.has(t)) continue;
      have.add(t);
      fresh.push({ lat: r.lat, lng: r.lng, speed: r.speed, recorded_at: r.recorded_at });
    }
    if (!fresh.length) return false;
    const pts = s.pts.concat(fresh)
      .sort((a, b) => Date.parse(a.recorded_at) - Date.parse(b.recorded_at));
    const keepFrom = Date.parse(pts[pts.length - 1].recorded_at) - MOTION_WINDOW_MS;
    s.pts = pts.filter(p => Date.parse(p.recorded_at) >= keepFrom);
    if (isFinite(s.fromMs)) s.fromMs = Math.max(s.fromMs, keepFrom);
    return true;
  }

  /**
   * Reads breadcrumbs for these members, one request for all of them. Each
   * member's window ends at their own last sign of life, so a phone that went
   * quiet mid-drive an hour ago still reads as having been driving.
   */
  async function readMotion(ids) {
    if (!S.sb || !S.keepId) return;
    const want = [];
    for (const id of ids) {
      const m = S.members.find(x => x.id === id);
      if (!m || isPausedRow(m) || !m.last_seen) continue;
      const seenMs = Date.parse(m.last_seen);
      if (!isFinite(seenMs)) continue;
      const s = motionSlot(id);
      // Read already, and no sign of life since: nothing can have changed.
      if (s.busy || (s.readSeenMs && seenMs <= s.readSeenMs)) continue;
      const newest = s.pts.length ? Date.parse(s.pts[s.pts.length - 1].recorded_at) : NaN;
      // A minute behind the newest: a batch queued on a bad connection lands
      // late, with older times than rows already read.
      const from = isFinite(s.fromMs) && isFinite(newest) ? newest - 60 * 1000 : seenMs - MOTION_WINDOW_MS;
      want.push({ id, m, s, from, seenMs });
    }
    if (!want.length) return;
    for (const w of want) w.s.busy = true;
    try {
      // Times quoted: PostgREST reserves '.' and ':' inside or().
      const or = want.map(w => 'and(member_id.eq.' + w.id + ',recorded_at.gt."'
        + new Date(w.from).toISOString() + '")').join(',');
      const { data, error } = await S.sb.from('location_history')
        .select('member_id,lat,lng,speed,recorded_at')
        .eq('keep_id', S.keepId).or(or)
        .order('recorded_at', { ascending: false }).limit(MOTION_READ_ROWS);
      // A failed read changes nothing: what is on screen stays, and the next
      // pin or resume asks again.
      if (error) { console.warn('readMotion', error.code || '', error.message || ''); return; }
      const rows = data || [];
      // A full page lost its oldest rows, so the read is complete only from
      // the oldest row it has.
      const floor = rows.length >= MOTION_READ_ROWS ? Date.parse(rows[rows.length - 1].recorded_at) : -Infinity;
      for (const w of want) {
        if (!isFinite(w.s.fromMs)) w.s.fromMs = Math.max(w.from, floor);
        addMotionPoints(w.id, rows.filter(r => r.member_id === w.id));
        w.s.readMs = Date.now();
        w.s.readSeenMs = w.seenMs;
        w.s.readLat = w.m.lat;
        w.s.readLng = w.m.lng;
      }
      motionChanged();
    } catch (e) {
      console.warn('readMotion', e);
    } finally {
      for (const w of want) w.s.busy = false;
    }
  }

  /**
   * A member's pin landed. Read their breadcrumbs again if what they are
   * doing may have changed: every MOTION_READ_MS while they are moving, and
   * otherwise once the pin is further from where it was at the last read
   * than the widest fix a pin is written from (CHECKED_IN_SLACK_M), so drift
   * round a parked phone reads nothing.
   */
  function notePin(m) {
    if (!m || isPausedRow(m) || typeof m.lat !== 'number' || typeof m.lng !== 'number') return;
    const mo = motionOf(m);
    if (mo && !mo.stale) scheduleDraw();   // the tail's head is the pin
    const s = motionSlot(m.id);
    if (s.busy || Date.now() - s.readMs < MOTION_READ_MS) return;
    const moved = s.readLat == null
      || distanceM(s.readLat, s.readLng, m.lat, m.lng) > CHECKED_IN_SLACK_M;
    if ((mo && !mo.stale) || moved) readMotion([m.id]);
  }

  /** motionFrom for a member as they stand, or null. Never during an SOS or
   *  a pause: those cards say something more important. */
  function motionOf(m) {
    if (!m || m.sos || isPausedRow(m) || typeof m.lat !== 'number' || typeof m.lng !== 'number') return null;
    const s = _motion.get(m.id);
    if (!s || !s.pts.length) return null;
    const pinMs = m.last_seen ? Date.parse(m.last_seen) : NaN;
    return motionFrom(s.pts, { ms: pinMs, inPlace: !!placeContaining(m.lat, m.lng) }, Date.now());
  }

  /**
   * The words for it. Live: "🚗 Driving for 6 min". Gone quiet: "🚗 Was
   * driving when last seen", beside the card's own last-seen time.
   */
  function motionText(m, mo) {
    const [ico, verb] = MOTION_WORDS[mo.mode] || MOTION_WORDS.walk;
    if (mo.stale) return ico + ' Was ' + verb.toLowerCase() + ' when last seen';
    let text = ico + ' ' + verb;
    // Timed on the moving phone's own clock at both ends. Not when the trip
    // began before what was read: "for 30 min" would be a guess.
    const s = _motion.get(m.id);
    const dur = mo.aliveMs - mo.startMs;
    if (s && isFinite(s.fromMs) && mo.startMs - s.fromMs >= 60 * 1000 && dur >= 60 * 1000) {
      text += ' for ' + formatDur(dur);
    }
    return text;
  }

  /** Where someone on the move is: whereIs without its "At", because "At
   *  School" is the wrong word for driving past it. */
  function whereMoving(m) {
    const near = nearestPlace(m.lat, m.lng);
    if (near && near.metres <= NEAR_PLACE_MAX_M) {
      return formatDistance(near.metres) + ' from ' + near.place.icon + ' ' + near.place.name;
    }
    return formatCoords(m.lat, m.lng);
  }

  // Redraws when what someone is doing changes. Going quiet is time passing,
  // which no event announces, so this also runs on a timer.
  let _motionSig = '';
  function motionChanged() {
    const sig = S.members.map(m => {
      const mo = motionOf(m);
      return m.id + ':' + (mo ? mo.mode + (mo.stale ? '-' : '+') : '');
    }).join('|');
    if (sig !== _motionSig) {
      _motionSig = sig;
      renderMembers();
    }
    scheduleDraw();
  }

  /**
   * The last MOTION_TAIL_MS of a moving member's trip, fading out behind
   * their pin: which way they are heading and roughly how fast, with no
   * number on it. Not for the member whose whole trail is on screen, and not
   * once their phone has gone quiet.
   */
  function drawMotionTails(ctx) {
    ctx.save();
    // Butt ends: the tail is drawn in short translucent pieces, and round
    // ends would overlap at every join and bead it.
    ctx.lineCap = 'butt';
    ctx.lineWidth = 5;
    ctx.strokeStyle = '#0E7C7B';
    for (const m of S.members) {
      if (m.id === S.trailMemberId) continue;
      const mo = motionOf(m);
      if (!mo || mo.stale) continue;
      const pinMs = m.last_seen ? Date.parse(m.last_seen) : NaN;
      const fromMs = Math.max(mo.startMs, (isFinite(pinMs) ? pinMs : mo.aliveMs) - MOTION_TAIL_MS);
      // Up to the pin, never past it: breadcrumbs are read a few seconds
      // ahead of the throttled pin, and a tail beyond its head reads backwards.
      const px = _motion.get(m.id).pts.filter(p => {
        const t = Date.parse(p.recorded_at);
        return t >= fromMs && !(t > pinMs);
      }).map(p => ll2px(p.lat, p.lng));
      px.push(ll2px(m.lat, m.lng));
      // Back from the head in pieces of a few pixels, each fainter by its
      // distance along the path, until MOTION_TAIL_PX.
      let along = 0;
      for (let i = px.length - 1; i > 0 && along < MOTION_TAIL_PX; i--) {
        const b = px[i], a = px[i - 1];
        const len = Math.hypot(b.x - a.x, b.y - a.y);
        for (let d = 0; d < len && along < MOTION_TAIL_PX; ) {
          const step = Math.min(6, len - d, MOTION_TAIL_PX - along);
          const p0 = d / len, p1 = (d + step) / len;
          const seen = Math.max(0, along + step / 2 - MOTION_TAIL_HIDDEN_PX);
          ctx.globalAlpha = 0.8 * (1 - seen / (MOTION_TAIL_PX - MOTION_TAIL_HIDDEN_PX));
          ctx.beginPath();
          ctx.moveTo(b.x + (a.x - b.x) * p0, b.y + (a.y - b.y) * p0);
          ctx.lineTo(b.x + (a.x - b.x) * p1, b.y + (a.y - b.y) * p1);
          ctx.stroke();
          d += step;
          along += step;
        }
      }
    }
    ctx.restore();
  }

  // Stays at saved places, from arrived/left pairs (4.12.1).
  //
  // Paired per place: a "left" ends that place's stay. Until 4.12.1 one stay
  // was open at a time and a "left" ended whichever it was, so someone inside
  // two overlapping places got the wrong stay ended and an invented one. A
  // home next to a school read "School 08:01 to 08:03", then "School, from
  // midnight, left 15:10".
  //
  // An arrival still ends any open stay at a place it does not overlap, as it
  // always did. Nobody is in both, and a departure that was never filed must
  // not leave a stay open for days. Places that overlap can both be open.
  //
  // `prior` (oldest first) is replayed only to find what was open at
  // midnight; those stays start at dayStartMs. Pure apart from S.places.
  function staysFrom(prior, checkins, dayStartMs, endMs) {
    const stays = [];
    const open = new Map();          // place_id, or the place text before v13
    const keyOf = (c) => c.place_id || c.place;
    const placeOf = (id) => (id && (S.places || []).find(p => p.id === id)) || null;
    const overlap = (a, b) => !!a && !!b
      && distanceM(a.lat, a.lng, b.lat, b.lng) < a.radius_m + b.radius_m;
    let recording = false;
    const close = (key, t, stillThere) => {
      const s = open.get(key);
      open.delete(key);
      if (recording) {
        stays.push({ kind: 'stay', place: s.place, startMs: s.startMs, endMs: t,
          fromPrev: !!s.fromPrev, stillThere: !!stillThere });
      }
    };
    const apply = (c) => {
      const t = new Date(c.created_at).getTime();
      const key = keyOf(c);
      if (c.type === 'arrived') {
        const here = placeOf(c.place_id);
        for (const [k, s] of [...open]) {
          if (k === key || !overlap(here, placeOf(s.placeId))) close(k, t);
        }
        open.set(key, { place: c.place, placeId: c.place_id || null, startMs: t });
      } else if (c.type === 'left') {
        if (open.has(key)) close(key, t);
        else if (recording) {
          stays.push({ kind: 'stay', place: c.place, startMs: dayStartMs, endMs: t,
            fromPrev: true, stillThere: false });
        }
      }
    };
    prior.forEach(apply);
    for (const s of open.values()) { s.startMs = dayStartMs; s.fromPrev = true; }
    recording = true;
    checkins.forEach(apply);
    for (const k of [...open.keys()]) close(k, endMs, true);
    return stays;
  }

  /** The finished stays in a run of check-ins: where tripsFrom cuts a trip. */
  function stopsFrom(checkins) {
    return staysFrom([], checkins, 0, Date.now()).filter(s => !s.fromPrev && !s.stillThere);
  }

  // Merge stays (check-in pairs), trips (breadcrumbs) and one-off events
  // (manual / SOS check-ins) into a single chronological list. A trip that
  // ran through a stay is two trips either side of it (splitAtStops), so the
  // stay is listed between them rather than after the drive it fell in.
  function buildTimeline(points, checkins, prior, dayStartMs, dayEndMs) {
    const stays = staysFrom(prior, checkins, dayStartMs, Math.min(Date.now(), dayEndMs));
    const entries = stays.slice();

    S.tlTrips = tripsFrom(points, stays.filter(s => !s.fromPrev && !s.stillThere)).slice();
    S.tlTrips.forEach((t, i) => { t.idx = i; entries.push(t); });

    for (const c of checkins) {
      if (c.type === 'sos' || c.type === 'manual') {
        const t = new Date(c.created_at).getTime();
        entries.push({ kind: 'event', type: c.type, place: c.place, startMs: t, endMs: t });
      }
    }

    entries.sort((a, b) => a.startMs - b.startMs);
    return entries;
  }

  function renderTimeline(entries) {
    const host = $('tl-feed');
    if (!host) return;
    clear(host);
    if (!entries.length) {
      host.appendChild(el('div', { class: 'empty' }, [
        el('div', { class: 'big', text: '🗓️' }),
        'No history for this day'
      ]));
      return;
    }
    for (const e of entries) {
      let ico, title, sub, ds = null, cls = 'tl-row';
      if (e.kind === 'stay') {
        // place strings are stored as "icon name" (e.g. "🏠 Home").
        const sp = e.place.indexOf(' ');
        ico = sp > 0 ? e.place.slice(0, sp) : '📍';
        title = sp > 0 ? e.place.slice(sp + 1) : e.place;
        const from = e.fromPrev ? 'From midnight' : 'Arrived ' + formatClock(e.startMs);
        const to = e.stillThere ? '' : ' · left ' + formatClock(e.endMs);
        sub = from + to + ' · ' + formatDur(e.endMs - e.startMs);
        ds = { action: 'tl-stay', place: e.place };
        cls += ' tap';
      } else if (e.kind === 'trip') {
        ico = e.mode === 'drive' ? '🚗' : e.mode === 'ride' ? '🚴' : '🚶';
        title = (e.mode === 'drive' ? 'Drive' : e.mode === 'ride' ? 'Ride' : 'Walk') +
                ' · ' + formatDist(e.distM);
        sub = formatClock(e.startMs) + '–' + formatClock(e.endMs) +
              ' · ' + formatDur(e.durMs) +
              (e.mode !== 'walk' && e.maxSp ? ' · top ' + Math.round(e.maxSp * 3.6) + ' km/h' : '');
        ds = { action: 'tl-trip', idx: e.idx };
        cls += ' tap';
      } else {
        ico = e.type === 'sos' ? '🆘' : '📍';
        title = e.type === 'sos' ? 'SOS alert' : e.place;
        sub = formatClock(e.startMs);
        if (e.type === 'sos') cls += ' sos';
      }
      host.appendChild(el('div', { class: cls, dataset: ds || undefined }, [
        el('div', { class: 'tl-ico', text: ico }),
        el('div', { class: 'tl-body' }, [
          el('div', { class: 'tl-title', text: title }),
          el('div', { class: 'tl-sub', text: sub })
        ]),
        ds && ds.action === 'tl-trip' ? el('div', { class: 'tl-go', text: '🗺️' }) : null
      ]));
    }
  }

  // Centre + zoom the map so every point of the trip is on screen.
  function fitTrail(pts) {
    let minLa = 90, maxLa = -90, minLo = 180, maxLo = -180;
    for (const p of pts) {
      if (p.lat < minLa) minLa = p.lat;
      if (p.lat > maxLa) maxLa = p.lat;
      if (p.lng < minLo) minLo = p.lng;
      if (p.lng > maxLo) maxLo = p.lng;
    }
    S.mLat = (minLa + maxLa) / 2;
    S.mLng = (minLo + maxLo) / 2;
    const spanM = Math.max(250, distanceM(minLa, minLo, maxLa, maxLo));
    const cv = $('map-canvas');
    const px = Math.min(cv ? cv.clientWidth : 600, cv ? cv.clientHeight : 600) || 600;
    // Web Mercator: metres/px halves per zoom level; solve for the zoom
    // where the trip's diagonal (plus margin) fits the shorter side.
    const z = Math.log2(156543.03392 * Math.cos(S.mLat * Math.PI / 180) * px / (spanM * 1.4));
    S.mZoom = Math.max(3, Math.min(17, Math.floor(z)));
  }

  function showTripOnMap(idx) {
    const trip = S.tlTrips[idx];
    if (!trip || !trip.pts || !trip.pts.length) return;
    // A past trip is finished: nothing live may append to it (the old
    // keep-wide stream used to tack today's fixes onto yesterday's drive).
    unsubscribeTrail();
    S.trail = trip.pts;
    S.trailCheckins = S.trailStops = null;   // one trip, already cut
    S.trailMemberId = S.tlMemberId;
    S.trailLabel = tlDayLabel(S.tlDayOffset);
    fitTrail(trip.pts);
    updateTrailPill();
    drawMap();
    closeDrawer();
  }

  function focusStayPlace(placeStr) {
    const p = (S.places || []).find(x => x.icon + ' ' + x.name === placeStr);
    if (!p) return;
    S.mLat = p.lat; S.mLng = p.lng; S.mZoom = 16;
    drawMap();
    closeDrawer();
  }

  // ── ACTIONS ────────────────────────────────────────────────────
  function focusMember(id) {
    const m = S.members.find(x => x.id === id);
    if (m && m.lat != null) {
      S.mLat = m.lat; S.mLng = m.lng; S.mZoom = 15;
      drawMap();
      $('sidebar').classList.remove('mob');
    }
    loadTrail(id);
  }

  // Load a member's last-24h breadcrumb trail and show it on the map.
  async function loadTrail(memberId) {
    if (!memberId || !S.keepId) return;
    const cutoff = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
    const endIso = new Date(Date.now() + 3600 * 1000).toISOString();
    try {
      // Page the full 24h window so a heavy day's trail isn't capped at
      // ~2000 points (~30 km) — the old single-request limit truncated
      // long or multi-trip days. fetchHistoryPaged returns chronological.
      // Selects `speed` even though drawing does not need it, so that these
      // rows and the timeline's are the SAME shape. tripStats reads speed,
      // both paths run it through tripsFrom, and two fetches of one member's
      // points differing only in their columns is how the memo above came to
      // hand the timeline a speed-less answer.
      //
      // The member's arrived/left rows come with it, so the map and the pill
      // cut trips at the same stops as History (4.12.1). If they can't be
      // read the trail is drawn uncut, as before, rather than not at all.
      const [{ data, error }, cis] = await Promise.all([
        fetchHistoryPaged(memberId, cutoff, endIso, 'lat,lng,speed,recorded_at'),
        S.sb.from('checkins')
          .select('type,place,place_id,created_at')
          .eq('keep_id', S.keepId).eq('member_id', memberId)
          .in('type', ['arrived', 'left'])
          .gte('created_at', cutoff)
          .order('created_at', { ascending: true }).limit(200)
      ]);
      if (error) { console.warn('loadTrail', error); return; }
      if (cis.error) console.warn('loadTrail: check-ins', cis.error);
      S.trail = data;
      S.trailMemberId = memberId;
      S.trailLabel = '24h';
      S.trailCheckins = cis.error ? null : (cis.data || []);
      S.trailStops = S.trailCheckins ? stopsFrom(S.trailCheckins) : null;
      // The rolling 24h trail is the only one that grows live.
      subscribeTrail(memberId);
      updateTrailPill();
      drawMap();
    } catch (e) { console.warn('loadTrail', e); }
  }

  function clearTrail() {
    S.trail = [];
    S.trailCheckins = S.trailStops = null;
    S.trailMemberId = null;
    unsubscribeTrail();
    updateTrailPill();
    drawMap();
  }

  function updateTrailPill() {
    const pill = $('trail-pill');
    if (!pill) return;
    if (!S.trailMemberId) { pill.style.display = 'none'; return; }
    const m = S.members.find(x => x.id === S.trailMemberId);
    const who = m ? (m.id === S.myId ? 'Your' : m.name + "’s") : 'Member';
    const lbl = $('trail-pill-lbl');
    if (lbl) {
      const trips = S.trail.length ? tripsFrom(S.trail, S.trailStops).length : 0;
      if (!S.trail.length) {
        lbl.textContent = '🧭 ' + who + ' trail · no points yet';
      } else if (!trips) {
        // Points, but nothing that went anywhere. Says so plainly rather
        // than reading as a failure to load — a stationary day is a real
        // and correct answer.
        lbl.textContent = '🧭 ' + who + ' trail · no trips · ' + (S.trailLabel || '24h');
      } else {
        lbl.textContent = '🧭 ' + who + ' trail · ' +
          trips + (trips === 1 ? ' trip' : ' trips') + ' · ' + (S.trailLabel || '24h');
      }
    }
    pill.style.display = 'flex';
  }

  // ── SOS ──────────────────────────────────────────────────────────
  //
  // The screen may only say an alert was sent once the server has the
  // check-in row — that row is what wakes the family. Until 4.9.0 this
  // wrapped both writes in try/catch and then announced "ALERT SENT —
  // Family has been notified!" unconditionally; but supabase-js RESOLVES
  // with { error } on every failure (offline included) instead of throwing,
  // so the catch never ran. With no signal — the likeliest place to need
  // one — a person was told help was on its way when nobody knew.
  //
  // Now: the row carries a client id, so a retry that lands twice is one
  // alert (a 23505 duplicate means an earlier attempt got through). Until it
  // lands the screen says NOT SENT, loudly, and keeps trying.
  let _sosPending = null;       // { row, rowSent, inFlight, cancelled, attempt }
  let _sosRetryTimer = null;
  const SOS_RETRY_MS = [2000, 5000, 10000, 30000];

  function newUuid() {
    if (window.crypto && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
    const b = crypto.getRandomValues(new Uint8Array(16));
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
  }

  // One place paints the SOS controls, from one of four states.
  function renderSosUi(state) {
    const active = state !== 'idle';
    $('sos-hdr')?.classList.toggle('ring', active);
    $('sos-big')?.classList.toggle('ring', active);
    const msg = $('sos-msg');
    if (msg) {
      msg.textContent =
          // 4.11.1: "sent", not "notified". What this app can know is that
          // the alert reached the family's server; the push to each phone
          // is best effort, and a phone that is off or has notifications
          // off shows it only when opened.
          state === 'sent'    ? '🆘 ALERT SENT to your family. Their phones are being alerted. '
                                + 'In an emergency, also call your local emergency number.'
        : state === 'sending' ? '🆘 Sending alert…'
        : state === 'failed'  ? '⚠️ ALERT NOT SENT YET. Can’t reach your family’s server. '
                                + 'Retrying automatically. In an emergency, call your local emergency number.'
        : 'Tap to send an emergency alert to all family members';
      msg.className = 'sos-msg' + (state === 'failed' ? ' fail' : active ? ' on' : '');
    }
    const can = $('cancel-sos');
    if (can) can.style.display = active ? 'inline-block' : 'none';
  }

  async function triggerSOS() {
    if (S.sosActive) { cancelSOS(); return; }
    const me = myMember();
    if (!me || !S.myId || !S.keepId) {
      toast('Still loading your Keep. Try again in a moment', 'err');
      return;
    }
    S.sosActive = true;
    // Stamp WHERE, not just who and when. This row is what the rest of the
    // family navigates to, and it has to keep meaning the same thing a week
    // later — so it records the position at the moment the alert was raised.
    // Best effort: a member with no fix yet still gets the alert out.
    const sosAt = (typeof me.lat === 'number' && typeof me.lng === 'number')
      ? { lat: me.lat, lng: me.lng } : {};
    _sosPending = {
      rowSent: false, inFlight: false, cancelled: false, attempt: 0,
      row: Object.assign({
        id: newUuid(),
        keep_id: S.keepId,
        member_id: S.myId,
        member_name: me.name,
        member_avatar: me.avatar,
        place: '🆘 Emergency SOS Alert',
        type: 'sos'
      }, sosAt)
    };
    renderSosUi('sending');
    await sendPendingSos();
  }

  async function sendPendingSos() {
    const p = _sosPending;
    if (!p || p.inFlight) return;
    if (_sosRetryTimer) { clearTimeout(_sosRetryTimer); _sosRetryTimer = null; }

    if (!p.rowSent) {
      p.inFlight = true;
      let error;
      try { ({ error } = await S.sb.from('checkins').insert(p.row)); } catch (e) { error = e || {}; }
      p.inFlight = false;
      const landed = !error || error.code === '23505';
      if (p.cancelled) {
        // Cancelled while the request was out. If it landed anyway the family
        // HAS been alerted, and the person has to know that.
        if (landed) toast('The SOS reached your family before it could be cancelled. Let them know you are OK', 'err');
        return;
      }
      if (!landed) {
        console.warn('sos insert', error && (error.code || error.message));
        renderSosUi('failed');
        p.attempt++;
        _sosRetryTimer = setTimeout(sendPendingSos, SOS_RETRY_MS[Math.min(p.attempt - 1, SOS_RETRY_MS.length - 1)]);
        return;
      }
      p.rowSent = true;
      renderSosUi('sent');
      toast('🆘 SOS alert sent!', 'bad');
    }

    // The member flag colours the map and the member list. The family has
    // already been woken by the row, so this retries quietly on failure.
    let error;
    try {
      ({ error } = await S.sb.from('keep_members')
        .update({ sos: true, status: '🆘 SOS ACTIVE' }).eq('id', S.myId));
    } catch (e) { error = e || {}; }
    if (_sosPending !== p) return;
    if (!error) { _sosPending = null; return; }
    p.attempt++;
    _sosRetryTimer = setTimeout(sendPendingSos, SOS_RETRY_MS[Math.min(p.attempt - 1, SOS_RETRY_MS.length - 1)]);
  }

  async function cancelSOS() {
    const pending = _sosPending;
    if (_sosRetryTimer) { clearTimeout(_sosRetryTimer); _sosRetryTimer = null; }
    _sosPending = null;
    if (pending && !pending.rowSent) {
      // Nothing reached the server, so nothing to take back — unless a
      // request is out right now, which sendPendingSos reports if it lands.
      pending.cancelled = true;
      S.sosActive = false;
      renderSosUi('idle');
      toast('SOS cancelled before it was sent', 'ok');
      return;
    }
    let error;
    try {
      ({ error } = await S.sb.from('keep_members')
        .update({ sos: false, status: STATUS_DEFAULT }).eq('id', S.myId));
    } catch (e) { error = e || {}; }
    if (error) {
      // The family still sees the SOS, so this screen must keep saying so.
      toast('Couldn’t reach your family’s server to cancel the SOS. Check your connection and tap Cancel again', 'err');
      return;
    }
    S.sosActive = false;
    renderSosUi('idle');
    toast('✅ SOS cancelled', 'ok');
  }

  // After a relaunch the button must reflect the DATABASE: S.sosActive used
  // to start false whatever the member row said, so with an SOS still active
  // the next tap raised a second one — past every mute — instead of
  // cancelling. Also runs when this member's row changes elsewhere.
  function syncSosFromRow() {
    if (_sosPending) return;                 // our own send is in charge
    const me = myMember();
    const active = !!(me && me.sos);
    if (active === S.sosActive) return;
    S.sosActive = active;
    renderSosUi(active ? 'sent' : 'idle');
  }

  // ── INVITE (owner only) ────────────────────────────────────────
  // The join code is no longer shown passively anywhere. It's revealed
  // (and rotatable) only here, and only to owners.
  let _inviteExpiryTimer = null;

  async function openInvite() {
    if (!amOwner()) { toast('Only an owner can manage invites', 'err'); return; }
    // The freshest code + expiry. From schema v16 through get_invite(), which
    // is owner-only on the server; the launch query no longer reads the code
    // at all, so "only owners see it" stops being a UI rule. An older
    // database has no get_invite, so it falls back to the keep row.
    let code = S.keepCode, expires = null;
    try {
      if (S.schemaVersion >= SCHEMA_WITH_GET_INVITE) {
        const { data, error } = await S.sb.rpc('get_invite', { p_keep_id: S.keepId });
        const row = Array.isArray(data) ? data[0] : data;
        if (error) toast(mapRpcError(error), 'err');
        else if (row) { code = row.keep_code; expires = row.code_expires_at; S.keepCode = code; }
      } else {
        const { data } = await S.sb.from('keeps')
          .select('code, code_expires_at').eq('id', S.keepId).single();
        if (data) { code = data.code; expires = data.code_expires_at; S.keepCode = code; }
      }
    } catch (_) {}
    renderInvite(code, expires);
    renderInviteApproval();
    renderInviteSignups();
    const sheet = $('invite-sheet');
    const scrim = $('invite-scrim');
    // Full height: at the half-sheet peek the QR code was cut in two.
    showSheet(sheet);
    if (scrim) scrim.classList.add('on');
    document.body.classList.add('sheet-open');
  }

  function renderInvite(code, expiresIso) {
    const codeEl = $('inv-code');
    if (codeEl) codeEl.textContent = code || '——';
    // A fresh code is a fresh link: the one shown for the old code goes.
    const box = $('inv-link');
    if (box) { box.textContent = ''; box.style.display = 'none'; }
    renderInviteQr(code);
    const expEl = $('inv-expiry');
    if (!expEl) return;
    if (_inviteExpiryTimer) { clearInterval(_inviteExpiryTimer); _inviteExpiryTimer = null; }
    const paint = () => {
      if (!expiresIso) { expEl.textContent = 'This code doesn’t expire.'; return; }
      const ms = new Date(expiresIso).getTime() - Date.now();
      if (ms <= 0) {
        expEl.textContent = '⚠️ This code has expired. Rotate for a fresh one.';
        // Greyed rather than hidden: still recognisably the invite, plainly
        // no longer one to scan.
        $('inv-qr')?.classList.add('expired');
        return;
      }
      const h = Math.floor(ms / 3600000), mn = Math.floor((ms % 3600000) / 60000);
      expEl.textContent = 'Expires in ' + (h > 0 ? h + 'h ' : '') + mn + 'm';
    };
    paint();
    // Live countdown while the modal is open.
    _inviteExpiryTimer = setInterval(paint, 30000);
  }

  // ── FIRST-RUN SETUP ────────────────────────────────────────────
  // Two permissions decide whether the app actually works in the
  // background, and neither was ever requested — they had to be set by
  // hand in system settings on every device:
  //
  //  • "Allow all the time" (ACCESS_BACKGROUND_LOCATION). Play Services
  //    ACCEPTS a geofence registration without it and then simply never
  //    delivers transitions unless the app is open. That is why some
  //    devices logged breadcrumbs perfectly but never fired arrived/left,
  //    and why rebooting "fixed" them — BootReceiver re-registered the
  //    fences from scratch.
  //  • Battery unrestricted. Doze otherwise suspends the foreground
  //    service and can disable GPS device-wide.
  //
  // Each row is checked live from the native reliability status, so the
  // sheet doubles as a repair screen if a permission is revoked later.
  const SETUP_ITEMS = [
    {
      key: 'fineLocation', required: true, icon: '📍',
      title: 'Location access',
      why: 'Needed to show your place on the family map. Without it you can still see your family, but they can’t see you.',
      // 4.13.2: Approximate is its own state, fixed by one switch.
      whyApprox: 'Roamkeep has only your approximate location, which can’t tell one place from the next, so it shares nothing. Turn on “Use precise location”.',
      action: 'setup-fix-location', cta: 'Allow'
    },
    {
      key: 'backgroundLocation', required: true, icon: '🌙',
      title: 'Allow all the time',
      why: 'Without this, arrive and leave alerts only work while the app is open.',
      action: 'setup-fix-background', cta: 'Allow'
    },
    {
      key: 'ignoringBatteryOptimizations', required: false, icon: '🔋',
      title: 'Unrestricted battery',
      why: 'Stops the phone suspending tracking once it has been idle a while.',
      action: 'setup-fix-battery', cta: 'Allow'
    },
    {
      // 4.13.0: optional. Activity recognition tells the phone within about
      // a minute that a drive, ride or walk has started, which wakes GPS
      // even when the phone's own position is out of date (a school run
      // went unrecorded that way on 2026-11-10). Used on the phone only.
      key: 'activityRecognition', required: false, icon: '🚶',
      title: 'Physical activity',
      why: 'Notices the moment a drive or walk starts, even when your phone’s position is out of date. Used on this phone only, never sent anywhere.',
      action: 'setup-fix-activity', cta: 'Allow'
    },
    {
      // 4.11.1: required. Roamkeep shows a notification whenever it shares
      // your location, and stops sharing if it can't (see
      // applyDisclosureState). This also answers for a blocked tracking
      // channel, not only Android 13's permission.
      key: 'notifications', required: true, icon: '🔔',
      title: 'Notifications',
      why: 'Roamkeep always shows a notification while it shares your location. With notifications off, sharing stops. Also how arrive/leave alerts and SOS reach you.',
      action: 'setup-fix-notifications', cta: 'Allow'
    }
  ];

  // Push every place we know about back down to the native side and
  // re-register its fence. Used after any permission grant. This is the
  // repair path for devices whose first run armed nothing, so it must not
  // depend on native state — S.places is the source of truth here.
  // Several things can trigger a re-arm on a single app open (launch, the
  // resume reconcile, a grant from the setup sheet). Arming is idempotent,
  // but doing it three times over wrote three journal lines per place and
  // buried everything else — so collapse near-simultaneous requests.
  let _lastArmMs = 0;
  const ARM_THROTTLE_MS = 15000;
  // Set once the setup sheet has been opened to ask for Physical activity.
  const ACTIVITY_ASKED_KEY = 'rk_activity_asked';
  // The required rows that were missing at the last launch (4.13.2).
  const SETUP_SEEN_KEY = 'rk_setup_seen';

  // What the OS is currently registered for, as a comparable string.
  // Anything that changes a fence's geometry has to be in here, or a
  // moved pin / edited radius would look identical to the armed set.
  //
  // NAME AND ICON ARE IN HERE TOO, and not for the geometry's sake: the
  // native side keeps its own copy of them in PrefsStore, and
  // GeofenceReceiver composes its check-in text from that copy. With
  // geometry alone, a RENAME never re-armed — so a renamed place went on
  // filing check-ins under its old name indefinitely, on every device
  // that wasn't in the foreground when the edit happened. Same bug family
  // as the never-armed add (fixed in 4.5.2) and the never-pruned delete (4.5.5),
  // one field narrower. Keep this in step with GeofenceArmer.signature().
  function placesSignature() {
    return (S.places || [])
      .map(p => [p.id, p.lat, p.lng, p.radius_m, p.name, p.icon].join(':'))
      .sort()
      .join('|');
  }
  // Signature of the set we last successfully pushed to the OS. Empty
  // means "we have never armed", which must not compare equal to a real
  // (also empty) place list — hence the null, not ''.
  let _armedSig = null;

  async function rearmGeofencesFromPlaces(why, force) {
    if (!isNative()) return 0;
    const places = S.places || [];
    // An empty list is not the same as nothing to do: armPlaces prunes
    // whatever the native side still holds, so "the family deleted every
    // place" has to reach it.
    //
    // 4.11.1: skip an empty list only while this session has never READ
    // the list (S._placesLoaded). The old test, "we have never armed",
    // also skipped it on every cold start, although the native side keeps
    // its places from the last session: so a family whose last place was
    // deleted while this phone was closed kept that fence for good.
    if (!places.length && !S._placesLoaded) return 0;
    if (!force && Date.now() - _lastArmMs < ARM_THROTTLE_MS) {
      console.info('skip re-arm (' + why + '): armed ' +
        Math.round((Date.now() - _lastArmMs) / 1000) + 's ago');
      return 0;
    }
    _lastArmMs = Date.now();
    const NG = nativeGeo();
    // One bridge call, one registration, one journal line.
    if (NG && typeof NG.armPlaces === 'function') {
      // The list being armed, fixed now: S.places can change while the
      // bridge call is out, and what is recorded must be what was sent.
      const sig = placesSignature();
      try {
        const res = await NG.armPlaces({
          places: places.map(p => ({
            id: p.id, name: p.name, icon: p.icon || '📍',
            lat: p.lat, lng: p.lng, radius: p.radius_m
          }))
        });
        console.info('armed geofences (' + why + ')', res);
        // 4.11.1: native answers once Play Services has, with ok:false if
        // it refused. Only an accepted list is recorded; a refused one
        // leaves the record empty, so the next resume tries again.
        _armedSig = (res && res.ok === false) ? null : sig;
        return (res && res.armed) || 0;
      } catch (e) { console.warn('armPlaces', e); _armedSig = null; return 0; }
    }
    // Older native build without armPlaces: fall back to one call per place.
    for (const p of places) await syncNativeAddPlace(p);
    _armedSig = placesSignature();
    return places.length;
  }

  async function setupStatus() {
    const NG = nativeGeo();
    if (!NG || typeof NG.getReliabilityStatus !== 'function') return null;
    try { return await NG.getReliabilityStatus(); } catch (_) { return null; }
  }

  // Whether launch should open the setup sheet by itself (4.13.2): only when
  // a required row is missing now that was not missing at the last launch,
  // which includes the first launch ever. Until 4.13.2 it opened at every
  // launch while anything required was missing, so a person who had said no
  // to one permission met the same sheet every time they opened the app.
  // Now they meet it once, and after that the banner says what is off.
  // Revoking something later counts as new, so the sheet comes back for it.
  async function setupNewlyMissing(st) {
    const missing = SETUP_ITEMS.filter(i => i.required && !st[i.key]).map(i => i.key);
    const seenRaw = await prefGet(SETUP_SEEN_KEY);
    await prefSet(SETUP_SEEN_KEY, missing.join(','));
    if (seenRaw == null) return missing.length > 0;
    const seen = seenRaw.split(',');
    return missing.some(k => !seen.includes(k));
  }

  // What was missing at launch and has been granted since is no longer
  // "seen missing", so losing it again opens the sheet at the next launch.
  // Called whenever the permissions are read (applyDisclosureState).
  async function forgetGranted(st) {
    const seenRaw = await prefGet(SETUP_SEEN_KEY);
    if (!seenRaw) return;
    const kept = seenRaw.split(',').filter(k => !st[k]).join(',');
    if (kept !== seenRaw) await prefSet(SETUP_SEEN_KEY, kept);
  }

  // 4.13.2: one line under the header for the first thing the sheet would
  // ask for: what is off, what it costs, and a tap to fix it. It is what a
  // person who has declined a permission sees instead of the sheet.
  function renderSetupBanner(st) {
    const b = $('setup-banner');
    if (!b) return;
    let text = '', action = 'open-setup', soft = false;
    if (!st.fineLocation) {
      text = st.approximateLocation
        ? '📍 You’re not sharing your location: Roamkeep has only your approximate location. Tap to fix.'
        : '📍 You’re not sharing your location: location is off for Roamkeep. Tap to fix.';
    } else if (!st.notifications) {
      text = '🔕 Location sharing is off because notifications are off for Roamkeep. Tap to turn them on.';
      action = 'setup-fix-notifications';
    } else if (!st.backgroundLocation) {
      text = '🌙 Arrive and leave alerts only work while Roamkeep is open. Tap to fix.';
      soft = true;
    }
    b.textContent = text;
    b.dataset.action = action;
    b.classList.toggle('soft', soft);
    b.style.display = text ? 'block' : 'none';
  }

  async function openSetup() {
    if (!isNative()) { toast('Setup steps only apply to the Android app'); return; }
    await renderSetup();
    const sheet = $('setup-sheet');
    const scrim = $('setup-scrim');
    showSheet(sheet);
    if (scrim) scrim.classList.add('on');
    document.body.classList.add('sheet-open');
  }

  function closeSetup() {
    const sheet = $('setup-sheet');
    const scrim = $('setup-scrim');
    if (sheet) sheet.classList.remove('open', 'half', 'full');
    if (scrim) scrim.classList.remove('on');
    document.body.classList.remove('sheet-open');
    // Just created a Keep (createKeep): the invite comes next, once this
    // sheet is out of the way.
    if (S.inviteAfterSetup) {
      S.inviteAfterSetup = false;
      setTimeout(openInvite, 300);
    }
  }

  async function renderSetup() {
    const host = $('setup-rows');
    if (!host) return;
    const st = await setupStatus();
    clear(host);
    for (const item of SETUP_ITEMS) {
      const ok = !!(st && st[item.key]);
      host.appendChild(el('div', { class: 'setup-row' + (ok ? ' ok' : '') }, [
        el('div', { class: 'setup-ico', text: ok ? '✅' : item.icon }),
        el('div', { class: 'setup-body' }, [
          el('div', { class: 'setup-title', text: item.title +
            (item.required ? '' : ' (recommended)') }),
          el('div', { class: 'setup-why', text: ok ? 'All set.'
            : (item.whyApprox && st && st.approximateLocation) ? item.whyApprox : item.why })
        ]),
        ok ? null : el('button', {
          class: 'setup-btn', dataset: { action: item.action }, text: item.cta
        })
      ]));
    }
    const foot = $('setup-foot');
    if (foot) {
      const missing = SETUP_ITEMS.filter(i => !(st && st[i.key]));
      foot.textContent = missing.length
        ? 'Tap Allow on each item. Some open Android settings. Come back here afterwards and this list updates itself. Anything you leave off, Roamkeep works without.'
        : 'Everything is set up. Your Keep will stay up to date in the background.';
    }
  }

  // The Location row's Allow: the affirmative tap the disclosure exists to
  // collect. Android stops showing its dialog once it has been refused
  // ("Don't allow" twice, or Approximate turned down) and then answers at
  // once; until 4.13.2 the row then only said "Location permission denied",
  // for good. An answer that quick sends the person to the app's settings
  // with the switch named, as the other rows do. A slower no was the person
  // choosing, so it is left alone, and the row says what Approximate costs.
  async function setupFixLocation() {
    const { status, ms } = await requestLocationPermission();
    const st = await setupStatus();
    if (st && st.fineLocation) {
      // The row was showing it missing, whatever this session last saw, so
      // this is location coming back: applyDisclosureState re-arms the
      // places (nothing retries on its own), starts sharing, and says so.
      S._locationOff = true;
      await applyDisclosureState(st);
    } else if (status === null || ms < 500) {
      toast(st && st.approximateLocation
        ? 'Turn on “Use precise location” under Permissions → Location'
        : 'Choose “Allow all the time” under Permissions → Location, with “Use precise location” on');
      const NG = nativeGeo();
      try { if (NG) await NG.openAppSettings(); } catch (_) {}
      return;
    }
    // A dialog over the app fires no resume, so nothing else would redraw
    // the banner for an answer of Approximate.
    if (st) renderSetupBanner(st);
    await renderSetup();
  }

  // "Allow all the time". Android insists this is asked for on its own,
  // after foreground is granted; from API 30 the runtime dialog may not
  // offer it at all, so we fall back to the app's settings page.
  async function setupFixBackground() {
    const NG = nativeGeo();
    if (!NG || typeof NG.requestBackgroundLocation !== 'function') return;
    let res = null;
    try { res = await NG.requestBackgroundLocation(); } catch (_) {}
    const status = res && res.status;
    if (status === 'needsForeground') {
      toast('Allow location access first', 'err');
      await setupFixLocation();
      return;
    }
    if (status !== 'granted') {
      // No dialog, or declined — send them where the setting actually lives.
      toast('Choose “Allow all the time” under Permissions → Location');
      try { await NG.openAppSettings(); } catch (_) {}
      return;
    }
    // Granted. The native side re-arms whatever it has stored, but that
    // list is empty on a device whose first run predated the permission —
    // so re-seed from S.places too.
    await rearmGeofencesFromPlaces('background permission granted');
    _hadBackgroundLocation = true;
    toast('✅ Background location on. Arrive/leave alerts are live', 'ok');
    await renderSetup();
  }

  async function setupFixBattery() {
    const NG = nativeGeo();
    if (!NG || typeof NG.requestIgnoreBatteryOptimizations !== 'function') return;
    try { await NG.requestIgnoreBatteryOptimizations(); } catch (_) {}
    // The dialog resolves immediately; the answer lands when we resume.
  }

  // Physical activity (4.13.0, optional). Android stops showing the dialog
  // after it has been refused twice and answers at once; an answer that
  // quick means no dialog was shown, so go where the setting lives instead
  // of doing nothing. A slower "denied" is the person saying no: leave it.
  async function setupFixActivity() {
    const NG = nativeGeo();
    if (!NG || typeof NG.requestActivityRecognition !== 'function') return;
    const t0 = Date.now();
    let res = null;
    try { res = await NG.requestActivityRecognition(); } catch (_) {}
    if (res && res.status === 'granted') {
      toast('✅ Trips starting are noticed sooner now', 'ok');
    } else if (Date.now() - t0 < 500) {
      toast('Choose Allow under Permissions → Physical activity');
      try { await NG.openAppSettings(); } catch (_) {}
      return;
    }
    await renderSetup();
  }

  async function setupFixNotifications() {
    // Registering the token and creating the channels is what actually makes
    // push work; this used to request the permission and stop there, so a
    // grant from the sheet did nothing until the next launch. Now that
    // launchApp defers push init behind the disclosure gate, that gap would
    // have swallowed the whole first session.
    await initPushNotifications(true);
    // 4.11.1: once the prompt has been refused, or the tracking channel
    // blocked, Android shows no dialog again; the only way back is the
    // app's notification settings. Go there rather than doing nothing.
    const st = await setupStatus();
    if (st && !st.notifications) {
      const NG = nativeGeo();
      if (NG && typeof NG.openNotificationSettings === 'function') {
        try { await NG.openNotificationSettings(); } catch (e) { console.warn('openNotificationSettings', e); }
      }
    }
    await renderSetup();
    await reconcileSetup();
  }

  // Called on every resume. Permission changes made in system settings
  // don't fire a callback in-app, so this is the only place we learn that
  // background location was granted — and geofences registered while it
  // was missing stay inert until they're re-registered.
  let _hadBackgroundLocation = null;
  async function reconcileSetup() {
    if (!isNative()) return;
    const st = await setupStatus();
    if (!st) return;
    const nowHas = !!st.backgroundLocation;
    // Not while location itself was off: then it is location coming back
    // (applyDisclosureState below), which re-arms and says so itself.
    if (nowHas && _hadBackgroundLocation === false && !S._locationOff) {
      // Re-seed through initNativeGeofence rather than the native
      // reArmGeofences: a device that first ran before permission was
      // granted has an EMPTY PrefsStore place list, and every native
      // re-arm path bails on an empty list. Only S.places knows the
      // real set, so the JS side has to push it down again.
      await rearmGeofencesFromPlaces('background permission granted');
      toast('✅ Arrive/leave alerts are now active', 'ok');
    }
    _hadBackgroundLocation = nowHas;
    // Physical activity allowed in system settings needs nothing here: every
    // resume restarts the tracking service, and its start registers activity
    // recognition whenever the permission is there.
    await applyDisclosureState(st);
    // Keep the sheet honest if it happens to be open.
    if ($('setup-sheet') && $('setup-sheet').classList.contains('open')) {
      await renderSetup();
    }
  }

  // 4.11.1: no sharing without the tracking notification. The privacy page
  // promises it "whenever it is recording your location", and with the
  // app's notifications off (or the tracking channel blocked) the native
  // side used to record anyway. Now it stops itself and sets this member's
  // status so the family can see; this side shows the person why, writes
  // nothing either, and starts sharing again once notifications are back.
  // Settings changes fire no callback, so this runs on every resume.
  //
  // 4.13.2: the same for precise location. Without it the native side does
  // not start, records the stop and gives the family STATUS_LOCATION_OFF;
  // this side shows the banner (renderSetupBanner), and when location comes
  // back re-arms the places and starts sharing. `launching`: launch's own
  // startGPS follows, so nothing is restarted from here then.
  async function applyDisclosureState(st, launching) {
    const off = !st.notifications;
    const locOff = !st.fineLocation;
    const wasOff = !!S._sharingStopped;
    const wasLocOff = !!S._locationOff;
    S._sharingStopped = off;
    S._locationOff = locOff;
    renderSetupBanner(st);
    await forgetGranted(st);
    // Location back, whether or not notifications let sharing run yet: the
    // places were never armed without it and nothing retries, and nothing
    // was started. restartGPS starts the foreground watch and the native
    // service, which stops itself again if notifications are still off.
    const locBack = wasLocOff && !locOff;
    if (locBack && !launching && !isPausedRow(myMember())) {
      await rearmGeofencesFromPlaces('location permission granted');
      restartGPS();
    }
    if (off || locOff) return;
    if (!wasOff && !locBack && !st.sharingStopped) return;
    // Back on. The service's own start clears the native stop and puts the
    // default status back; restarting it is the whole job here, except
    // when the person has paused (the service would stop again at once).
    if (!launching && !locBack && !isPausedRow(myMember())) await startNativeLocationUpdates();
    const me = myMember();
    if (me && (me.status === STATUS_NOTIFICATIONS_OFF || me.status === STATUS_LOCATION_OFF)) {
      try {
        const { error } = await S.sb.from('keep_members')
          .update({ status: STATUS_DEFAULT })
          .eq('id', S.myId)
          .in('status', [STATUS_NOTIFICATIONS_OFF, STATUS_LOCATION_OFF]);
        if (!error) { me.status = STATUS_DEFAULT; renderMembers(); }
      } catch (_) { /* best effort; the native side posts it too */ }
    }
    // Said only when this session saw it off; a stop that happened and
    // ended while the app was closed restarts quietly.
    if (locBack) toast('✅ Location is on, so sharing is back on', 'ok');
    else if (wasOff) toast('✅ Notifications are on, so location sharing is back on', 'ok');
  }

  function closeInvite() {
    const sheet = $('invite-sheet');
    const scrim = $('invite-scrim');
    if (sheet) sheet.classList.remove('open', 'half', 'full');
    if (scrim) scrim.classList.remove('on');
    document.body.classList.remove('sheet-open');
    if (_inviteExpiryTimer) { clearInterval(_inviteExpiryTimer); _inviteExpiryTimer = null; }
  }

  async function rotateCode() {
    if (!amOwner()) return;
    const btn = $('inv-rotate');
    if (btn) { btn.disabled = true; btn.textContent = '⏳ Rotating…'; }
    try {
      const { data, error } = await S.sb.rpc('rotate_keep_code', { p_keep_id: S.keepId });
      if (error) throw error;
      const row = Array.isArray(data) ? data[0] : data;
      if (row) { S.keepCode = row.keep_code; renderInvite(row.keep_code, row.code_expires_at); }
      toast('🔄 Fresh code generated', 'ok');
    } catch (e) {
      toast(mapRpcError(e), 'err');
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = '🔄 Rotate code'; }
    }
  }

  // ── SHARING & COPYING ──────────────────────────────────────────
  // Android's WebView has no navigator.share at all, and
  // navigator.clipboard.writeText fails whenever the page lacks focus (see
  // openDisconnectSheet for how that went). The native Share and Clipboard
  // plugins have neither problem; the web APIs remain for the PWA.

  /** @returns 'shared' | 'cancelled' | 'unavailable' | 'failed' */
  async function shareText(title, text) {
    const Share = window.Capacitor?.Plugins?.Share;
    try {
      if (isNative() && Share) { await Share.share({ title, text, dialogTitle: title }); return 'shared'; }
      if (navigator.share) { await navigator.share({ title, text }); return 'shared'; }
      return 'unavailable';
    } catch (e) {
      const m = String((e && (e.message || e.name)) || e);
      if (/cancel|abort/i.test(m)) return 'cancelled';
      console.warn('share failed', m);
      return 'failed';
    }
  }

  const canShare = () => !!((isNative() && window.Capacitor?.Plugins?.Share) || navigator.share);

  async function copyText(text) {
    const Clip = window.Capacitor?.Plugins?.Clipboard;
    try { if (isNative() && Clip) { await Clip.write({ string: text }); return true; } } catch (_) {}
    try { if (navigator.clipboard) { await navigator.clipboard.writeText(text); return true; } } catch (_) {}
    return false;
  }

  /** The clipboard's text, '' when empty, or null when it cannot be read. */
  async function readClipboardText() {
    const Clip = window.Capacitor?.Plugins?.Clipboard;
    try { if (isNative() && Clip) { const r = await Clip.read(); return (r && r.value) || ''; } } catch (_) {}
    try { if (navigator.clipboard?.readText) return await navigator.clipboard.readText(); } catch (_) {}
    return null;
  }

  async function shareInvite() {
    // An invite to a closed door fails at the other person's sign-up screen,
    // out of sight. Ask here instead, where it can be fixed in one tap — and
    // share regardless, since they may already have an account.
    const s = await loadSignups();
    if (s && s.state === 'closed' && confirm('New accounts are closed.\n\nOpen them for 3 days so ' +
      'they can join? (Not needed if they already have an account on this server.)')) {
      await applySignups('open3');
      renderInviteSignups();
    }
    // One link carries BOTH which family server to talk to and the join
    // code — what makes a cross-device invite possible at all when the app
    // is not compiled against a fixed backend.
    const link = buildSetupLink(S.keepCode);
    const text = 'Join our family on Roamkeep.\n\n' +
      'Tap this link on your Android phone. It connects Roamkeep to our family’s ' +
      'server and fills in the join code. No Roamkeep yet? The link shows you where to get it.\n\n' + link;
    const r = await shareText('Roamkeep invite', text);
    if (r === 'shared' || r === 'cancelled') return;
    // It did not go anywhere. Copy it, and put the link on screen either
    // way: a copy that fails silently is how invites used to disappear.
    const box = $('inv-link');
    if (box) { box.textContent = link; box.style.display = 'block'; }
    if (await copyText(text)) toast('Invite copied. Paste it into a message', 'ok');
    else toast('Press and hold the link to copy it', 'err');
  }

  // The same link as a QR code, for someone in the same room: their
  // Connect screen's Scan setup QR code reads it. Drawn on the phone
  // (qr.js, built from the qrcode package), never by a web service, which
  // would see every family's server address and invite code.
  async function renderInviteQr(code) {
    const host = $('inv-qr');
    if (!host) return;
    host.innerHTML = '';
    host.classList.remove('expired');
    const wrap = $('inv-qr-wrap');
    if (!code) { if (wrap) wrap.style.display = 'none'; return; }
    try {
      const Q = await loadBundle('qr.js', 'RoamkeepQR');
      host.innerHTML = await Q.svg(buildSetupLink(code));
      if (wrap) wrap.style.display = '';
    } catch (e) {
      console.warn('invite QR unavailable', (e && e.message) || e);
      if (wrap) wrap.style.display = 'none';
    }
  }

  // ── SELF-PAUSE (adults only) ───────────────────────────────────
  // Time-boxed with auto-resume — never an open-ended switch (the common
  // failure is going dark and forgetting). Pausing must STOP native
  // tracking, not just flag the column, so we tear down geofences + the
  // foreground service and re-arm at resume.
  let _autoResumeTimer = null;

  async function pauseMe(target) {
    const me = myMember();
    if (!me) return;
    if (me.member_type === 'child') { toast('Children can’t pause their own location', 'err'); return; }
    let until;
    if (target.dataset.evening) {
      // "This evening" = 6pm local today, or +2h if it's already evening.
      const d = new Date(); d.setHours(18, 0, 0, 0);
      if (d.getTime() <= Date.now() + 30 * 60000) d.setTime(Date.now() + 2 * 3600000);
      until = d;
    } else {
      until = new Date(Date.now() + (Number(target.dataset.mins) || 60) * 60000);
    }
    try {
      const { error } = await S.sb.rpc('pause_member', {
        p_member_id: S.myId, p_until: until.toISOString()
      });
      if (error) throw error;
      me.paused_until = until.toISOString();     // optimistic
      S._pausedActive = true;
      await applyPauseToNative(until.getTime());
      scheduleAutoResume();
      renderMembers(); renderPins();
      toast('⏸ Location paused until ' + pauseClock(until.toISOString()), 'ok');
    } catch (e) {
      me.paused_until = null;
      toast(mapRpcError(e), 'err');
    }
  }

  // reconcileMyPause() runs from three places (launch, resume, and the
  // realtime keep_members UPDATE), and on an app open after an expired
  // pause all three see paused_until still set in the DB. The RPC is
  // async, so without this guard all three fire before any completes —
  // producing three resume RPCs, three native re-arms and three toasts.
  let _resumeInFlight = null;

  // explicit: the person tapped Resume, ending a pause early. Otherwise the
  // pause has run out and this only catches the app up.
  async function resumeMe(explicit) {
    if (_resumeInFlight) return _resumeInFlight;
    _resumeInFlight = _resumeMeImpl(explicit === true);
    try { return await _resumeInFlight; } finally { _resumeInFlight = null; }
  }

  async function _resumeMeImpl(explicit) {
    const me = myMember();
    if (!me) return;
    let failed = null;
    try {
      const { error } = await S.sb.rpc('resume_member', { p_member_id: S.myId });
      if (error) throw error;
    } catch (e) { console.warn('resume_member', e); failed = e; }
    // 4.11.1: an EARLY resume the server refused leaves the pause standing.
    // The family still sees "paused", so this phone must not quietly start
    // recording again and say "resumed". A pause that has simply run out is
    // over whatever the RPC said, which is why that case goes on regardless.
    if (failed && explicit && isPausedRow(me)) {
      toast('Couldn’t resume sharing: ' + mapRpcError(failed) + '. You are still paused.', 'err');
      return;
    }
    S._pausedActive = false;
    me.paused_until = null;                        // optimistic regardless
    if (_autoResumeTimer) { clearTimeout(_autoResumeTimer); _autoResumeTimer = null; }
    await clearPauseOnNative();
    renderMembers(); renderPins();
    toast('▶️ Location sharing resumed', 'ok');
  }

  // Fire the local auto-resume exactly when paused_until passes, so the
  // pauser's own device re-arms tracking without waiting for a relaunch.
  function scheduleAutoResume() {
    if (_autoResumeTimer) { clearTimeout(_autoResumeTimer); _autoResumeTimer = null; }
    const me = myMember();
    if (!isPausedRow(me)) return;
    const ms = new Date(me.paused_until).getTime() - Date.now();
    // Cap the timer at ~signed-int-safe range; re-scheduled on resume/launch.
    _autoResumeTimer = setTimeout(() => { resumeMe(); }, Math.min(ms + 500, 24 * 3600000));
  }

  // Push the pause down to native: stop the foreground service, drop the
  // geofences, and persist a paused-until flag so BootReceiver / any
  // geofence kick won't silently restart tracking mid-pause.
  async function applyPauseToNative(untilMs) {
    // Stop the foreground @capacitor/geolocation watch (web + native) so it
    // stops feeding pushLocation.
    try {
      const Geo = window.Capacitor?.Plugins?.Geolocation;
      if (Geo && S.geoWatchId != null && Geo.clearWatch) { await Geo.clearWatch({ id: S.geoWatchId }); S.geoWatchId = null; }
    } catch (_) {}
    const NG = nativeGeo();
    if (NG && typeof NG.setPaused === 'function') {
      // setPaused persists the flag AND tears down the FGS + geofences
      // without wiping stored context/places (so resume re-arms cleanly).
      // Deliberately NOT clearAll() — that would wipe auth + places + the
      // pending-checkin queue.
      try { await NG.setPaused({ pausedUntil: String(untilMs || 0) }); }
      catch (e) {
        // 4.11.1: the person has just been told they are paused, so at the
        // very least stop recording. Swallowing this left tracking running
        // under a "paused" screen.
        console.warn('setPaused', e);
        try { await NG.stopLocationUpdates(); } catch (_) {}
      }
    } else if (NG) {
      // Older native build without setPaused: best-effort stop.
      try { await NG.stopLocationUpdates(); } catch (_) {}
    }
    S._nativeGeoReady = false;
    S._nativeLocReady = false;
  }

  // Undo applyPauseToNative: clear the native flag and re-arm the pipeline.
  async function clearPauseOnNative() {
    const NG = nativeGeo();
    if (NG && typeof NG.setPaused === 'function') { try { await NG.setPaused({ pausedUntil: '0' }); } catch (_) {} }
    // Re-register geofences + breadcrumb service, then re-arm foreground.
    _gpsFirst = true;
    await initNativeGeofence();
    startGPS();
  }

  // Reconcile native tracking with the DB pause state on launch/resume and
  // whenever a realtime UPDATE changes our own paused_until (e.g. resumed
  // from another device, or the pause simply elapsed while we were away).
  // S._pausedActive tracks whether WE'VE torn tracking down, so a resume
  // that happened elsewhere (multi-device) re-arms us instead of leaving
  // this device silently dark.
  function reconcileMyPause() {
    const me = myMember();
    if (isPausedRow(me)) {
      if (!S._pausedActive) { S._pausedActive = true; applyPauseToNative(new Date(me.paused_until).getTime()); }
      scheduleAutoResume();
    } else {
      if (S._pausedActive) {
        S._pausedActive = false;
        // Column still set (stale/past) → clear via RPC (also re-arms).
        // Already null (resumed on another device) → just re-arm native.
        if (me && me.paused_until) resumeMe(); else clearPauseOnNative();
      } else if (me && me.paused_until) {
        // Launched into a stale past-pause we never armed for → clear it.
        resumeMe();
      }
    }
  }

  // ── MEMBER MANAGEMENT (owner / adult) ──────────────────────────
  async function setMemberRole(t) {
    const id = t.dataset.id, role = t.dataset.role;
    try {
      const { error } = await S.sb.rpc('set_member_role', { p_member_id: id, p_role: role });
      if (error) throw error;
      toast(role === 'owner' ? '👑 Made an owner' : 'Owner role removed', 'ok');
    } catch (e) { toast(mapRpcError(e), 'err'); }
  }

  async function setMemberType(t) {
    const id = t.dataset.id, type = t.dataset.type;
    const m = S.members.find((x) => x.id === id);
    const name = (m && m.name) || 'this member';
    // The one change that takes rights away, so it is never a single stray
    // tap — and the owner knows the person will be told (checkMyRole).
    if (type === 'child' && !confirm('Mark ' + name + ' as a child?\n\nChildren can’t pause sharing ' +
      'their location or leave the Keep. ' + name + ' will be told on their phone.')) return;
    try {
      const { error } = await S.sb.rpc('set_member_type', { p_member_id: id, p_type: type });
      if (error) throw error;
      toast(type === 'child' ? '🧒 Marked as child. They’ll be told' : 'Marked as adult', 'ok');
    } catch (e) { toast(mapRpcError(e), 'err'); }
  }

  // ── ROLE NOTICES ───────────────────────────────────────────────
  // An owner can change what someone may do: mark them a child (no pausing,
  // no leaving), or make or unmake them an owner. Until 4.11.0 the person
  // was never told — the sharpest way to make Roamkeep look like
  // stalkerware, and the code is public. Now their phone says so, once.
  //
  // The last role and type this device saw are kept per device (like the
  // terms acceptance): a phone that missed the realtime event while
  // backgrounded still notices at its next load. The database does not
  // record who made a change, so the notice names an owner only when there
  // is exactly one it can have been.
  const ROLE_SEEN_KEY = 'rk_role_seen';

  async function loadRoleSeen() {
    try {
      const Prefs = window.Capacitor?.Plugins?.Preferences;
      const raw = Prefs ? (await Prefs.get({ key: ROLE_SEEN_KEY })).value : localStorage.getItem(ROLE_SEEN_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (_) { return null; }
  }

  async function saveRoleSeen(v) {
    const raw = JSON.stringify(v);
    try {
      const Prefs = window.Capacitor?.Plugins?.Preferences;
      if (Prefs) await Prefs.set({ key: ROLE_SEEN_KEY, value: raw });
      else localStorage.setItem(ROLE_SEEN_KEY, raw);
    } catch (_) {}
  }

  let _roleCheck = null;
  function checkMyRole() {
    // One at a time: a load and a realtime event can arrive together.
    _roleCheck = (_roleCheck || Promise.resolve()).then(checkMyRoleNow, checkMyRoleNow);
    return _roleCheck;
  }

  async function checkMyRoleNow() {
    const me = myMember();
    if (!me) return;
    const seen = await loadRoleSeen();
    let kind = null;
    if (!seen || seen.memberId !== me.id) {
      // First sight of this membership on this device: nothing to compare,
      // but being a child is worth saying once — it may have been decided
      // before any app could tell them.
      if (me.member_type === 'child') kind = 'child-first';
    } else if (seen.member_type !== me.member_type) {
      kind = me.member_type === 'child' ? 'to-child' : 'to-adult';
    } else if (seen.role !== me.role) {
      kind = me.role === 'owner' ? 'to-owner' : 'from-owner';
    }
    // Saved before it is shown: said once, even if the app is closed with
    // the notice still up.
    await saveRoleSeen({ memberId: me.id, member_type: me.member_type, role: me.role });
    if (kind) showRoleNotice(kind, me);
  }

  function roleNoticeText(kind, me) {
    const keep = S.keepName || 'your Keep';
    const others = S.members.filter((m) => m.role === 'owner' && m.id !== me.id);
    const who = others.length === 1 ? others[0].name : 'An owner';
    const canDisconnect = 'You can always disconnect this device in Settings, and your family will see that you did.';
    switch (kind) {
      case 'to-child': return {
        title: '🧒 You’ve been marked as a child',
        body: who + ' marked you as a child in ' + keep + '. Children can’t pause sharing their ' +
          'location or leave the Keep. ' + canDisconnect
      };
      case 'child-first': return {
        title: '🧒 You’re a child member of ' + keep,
        body: 'Children can’t pause sharing their location or leave the Keep. An owner decides ' +
          'that. ' + canDisconnect
      };
      case 'to-adult': return {
        title: 'You’re now an adult member',
        body: who + ' marked you as an adult in ' + keep + '. You can now pause sharing your ' +
          'location for a while, or leave the Keep.'
      };
      case 'to-owner': return {
        title: '👑 You’re now an owner of ' + keep,
        body: (others.length === 1 ? who + ' made you an owner. ' : '') +
          'Owners can invite people, decide who is a child, and remove members.'
      };
      default: return {
        title: 'You’re no longer an owner',
        body: who + ' removed your owner role in ' + keep + '. You’re still a member, and ' +
          'nothing else has changed.'
      };
    }
  }

  function showRoleNotice(kind, me) { showNotice(roleNoticeText(kind, me)); }

  // A one-time notice in the role sheet. One sheet at a time (the rule every
  // sheet here follows): wait for launch to settle — it may still open the
  // permission sheet — and then for any open sheet to be closed first.
  function showNotice({ title, body }, tries = 0) {
    if (!S._launchSettled || document.querySelector('.sheet.open')) {
      if (tries < 300) setTimeout(() => showNotice({ title, body }, tries + 1), 1000);
      return;
    }
    const t = $('role-title');
    if (t) t.textContent = title;
    const b = $('role-body');
    if (b) b.textContent = body;
    const sheet = $('role-sheet');
    const scrim = $('role-scrim');
    showSheet(sheet);
    if (scrim) scrim.classList.add('on');
    document.body.classList.add('sheet-open');
  }

  function closeRoleNotice() {
    const sheet = $('role-sheet');
    const scrim = $('role-scrim');
    if (sheet) sheet.classList.remove('open', 'half', 'full');
    if (scrim) scrim.classList.remove('on');
    document.body.classList.remove('sheet-open');
  }

  // ── PASSWORD RESET CODES (v17) ─────────────────────────────────
  // Redeeming a code changes the password but leaves the account's existing
  // sessions alone. So a member whose password was reset by somebody else
  // would carry on, signed in on their own phone, never knowing. Their row
  // in password_reset_codes is readable by them alone and kept after use
  // (hash cleared) precisely so that phone can say so: once when a code is
  // made, once when one is used. Said per device, like the role notices.
  const RESET_SEEN_KEY = 'rk_reset_seen';

  async function prefGet(key) {
    try {
      const Prefs = window.Capacitor?.Plugins?.Preferences;
      return Prefs ? (await Prefs.get({ key })).value : localStorage.getItem(key);
    } catch (_) { return null; }
  }

  async function prefSet(key, value) {
    try {
      const Prefs = window.Capacitor?.Plugins?.Preferences;
      if (Prefs) await Prefs.set({ key, value });
      else localStorage.setItem(key, value);
    } catch (_) {}
  }

  async function checkResetNotice() {
    if (!(S.schemaVersion >= SCHEMA_WITH_V17_ACCOUNTS) || !S.user) return;
    const { data, error } = await S.sb.from('password_reset_codes')
      .select('issued_by, issued_at, expires_at, redeemed_at')
      .eq('user_id', S.user.id).maybeSingle();
    if (error || !data) return;
    const event = data.redeemed_at ? 'used:' + data.redeemed_at : 'made:' + data.issued_at;
    // Tell the native side as well, news or not: a wake-up must never push
    // what this phone has shown, or what its own user just did. Every launch,
    // because sign-out and disconnect wipe the native copy (rc9 device test:
    // a member was re-told about a days-old reset after each reconnect).
    const NG = nativeGeo();
    if (NG && typeof NG.setResetSeen === 'function') NG.setResetSeen({ event }).catch(() => {});
    if ((await prefGet(RESET_SEEN_KEY)) === event) return;
    await prefSet(RESET_SEEN_KEY, event);
    // This phone redeemed it a moment ago (resetGo): not news to anyone here.
    if (data.redeemed_at && S._resetRedeemedHere) return;
    const issuer = S.members.find((m) => m.user_id === data.issued_by);
    const who = issuer ? issuer.name : 'An owner';
    const when = (iso) => new Date(iso).toLocaleString(undefined,
      { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
    const talkTo = issuer ? issuer.name : 'your Keep’s owners';
    if (data.redeemed_at) {
      showNotice({
        title: '🔑 Your password was changed',
        body: 'It was changed with a reset code from ' + who + ' (' + when(data.redeemed_at) + '). ' +
          'If that wasn’t you, talk to ' + talkTo + ', and change your password in Settings.'
      });
    } else {
      const live = new Date(data.expires_at).getTime() > Date.now();
      showNotice({
        title: '🔑 A reset code was made for your account',
        body: who + ' made a password reset code for your account (' + when(data.issued_at) + '). ' +
          (live ? 'It works until ' + new Date(data.expires_at).toLocaleTimeString(undefined,
            { hour: 'numeric', minute: '2-digit' }) + '. ' : 'It expired without being used. ') +
          'If you didn’t ask for one, talk to ' + talkTo + '.'
      });
    }
  }

  // An owner makes a code for a member who has forgotten their password.
  let _rcode = null;
  let _rcodeTimer = null;

  async function issueReset(t) {
    const m = S.members.find((x) => x.id === t.dataset.id);
    const name = (m && m.name) || 'this member';
    if (!confirm('Make a password reset code for ' + name + '?\n\nFor the next 15 minutes, anyone with the ' +
      'code and ' + name + '’s email can set a new password for their account, so give it only to ' + name +
      '. Roamkeep will tell them a code was made.')) return;
    const { data, error } = await S.sb.rpc('issue_password_reset', { p_member_id: t.dataset.id });
    if (error) { toast(mapRpcError(error), 'err'); return; }
    const code = Array.isArray(data) ? data[0] : data;
    _rcode = { code, name, expires: Date.now() + 15 * 60000 };
    const title = $('rcode-title');
    if (title) title.textContent = 'Reset code for ' + name;
    const c = $('rcode-code');
    if (c) c.textContent = code;
    const note = $('rcode-note');
    if (note) {
      note.textContent = 'Give it only to ' + name + '. On the sign-in screen they tap “Forgot password?”, ' +
        'then enter their email, this code and a new password. Five wrong tries and it stops working.';
    }
    const exp = $('rcode-exp');
    const paint = () => {
      if (!exp || !_rcode) return;
      const ms = _rcode.expires - Date.now();
      exp.textContent = ms <= 0 ? '⚠️ Expired. Make a new one.'
        : 'Works for ' + Math.max(1, Math.ceil(ms / 60000)) + ' more minute' + (ms > 60000 ? 's' : '');
      $('rcode-code')?.classList.toggle('expired', ms <= 0);
    };
    paint();
    if (_rcodeTimer) clearInterval(_rcodeTimer);
    _rcodeTimer = setInterval(paint, 15000);
    const sheet = $('rcode-sheet');
    const scrim = $('rcode-scrim');
    showSheet(sheet);
    if (scrim) scrim.classList.add('on');
    document.body.classList.add('sheet-open');
  }

  function closeRcode() {
    if (_rcodeTimer) { clearInterval(_rcodeTimer); _rcodeTimer = null; }
    _rcode = null;
    const c = $('rcode-code');
    if (c) c.textContent = '—';   // the code does not linger in the page
    const sheet = $('rcode-sheet');
    const scrim = $('rcode-scrim');
    if (sheet) sheet.classList.remove('open', 'half', 'full');
    if (scrim) scrim.classList.remove('on');
    document.body.classList.remove('sheet-open');
  }

  async function shareRcode() {
    if (!_rcode) return;
    const text = 'Your Roamkeep reset code: ' + _rcode.code + '\n\nOn the sign-in screen tap ' +
      '“Forgot password?”, then enter your email, this code and a new password. It works for 15 minutes.';
    const r = await shareText('Roamkeep reset code', text);
    if (r === 'shared' || r === 'cancelled') return;
    if (await copyText(text)) toast('Code copied. Paste it into a message', 'ok');
    else toast('Read the code out to them instead', 'err');
  }

  // Anyone signed in. GoTrue's own updateUser: no v17 needed.
  function openChangePassword() {
    closeSettings();
    ['pw-cur', 'pw-new', 'pw-again'].forEach((id) => { const e = $(id); if (e) e.value = ''; });
    setErr('pw-err', '');
    const sheet = $('pw-sheet');
    const scrim = $('pw-scrim');
    showSheet(sheet);
    if (scrim) scrim.classList.add('on');
    document.body.classList.add('sheet-open');
  }

  function closeChangePassword() {
    ['pw-cur', 'pw-new', 'pw-again'].forEach((id) => { const e = $(id); if (e) e.value = ''; });
    const sheet = $('pw-sheet');
    const scrim = $('pw-scrim');
    if (sheet) sheet.classList.remove('open', 'half', 'full');
    if (scrim) scrim.classList.remove('on');
    document.body.classList.remove('sheet-open');
  }

  // The current password goes with the new one (4.11.3), and the family's
  // server checks it once updated (engine.applyPasswordRules turns on
  // security_update_password_require_current_password): someone holding an
  // unlocked phone, or a copied session, can't change the password without
  // knowing it. Before the update the server ignores the field.
  async function changePasswordGo() {
    const cur = $('pw-cur')?.value || '';
    const a = $('pw-new')?.value || '';
    const b = $('pw-again')?.value || '';
    if (!cur) { setErr('pw-err', 'Enter your current password.'); return; }
    const weak = await passwordProblem(a, S.user && S.user.email);
    if (weak) { setErr('pw-err', weak); return; }
    if (a !== b) { setErr('pw-err', 'The two passwords don’t match.'); return; }
    setErr('pw-err', '');
    const btn = $('pw-go');
    if (btn) btn.disabled = true;
    const { error } = await S.sb.auth.updateUser({ password: a, current_password: cur });
    if (btn) btn.disabled = false;
    if (error) {
      const code = error.code || '';
      setErr('pw-err', code === 'current_password_mismatch' || code === 'current_password_required'
        || /current password/i.test(error.message || '')
        ? 'That isn’t your current password.'
        : /reauth|nonce/i.test(error.message || '')
          ? 'Your family’s server wants you to sign in again first. Sign out, sign back in, then try again.'
          : error.message);
      return;
    }
    closeChangePassword();
    toast('🔑 Password changed', 'ok');
  }

  async function removeMember(t) {
    const id = t.dataset.id, name = t.dataset.name || 'this member';
    // From v17 the server rotates the join code on removal: the removed
    // phone keeps the invite it joined with, and without approval that code
    // let them straight back in. Unused invites die with it, so say so first.
    const rotates = S.schemaVersion >= SCHEMA_WITH_V17_ACCOUNTS;
    // 4.11.1: from v18 removing someone deletes their account on this
    // server too ("leaving deletes you"), so say so; on an older server it
    // still leaves their sign-in behind.
    const deletes = S.schemaVersion >= SCHEMA_WITH_LEAVE_DELETES;
    if (!confirm('Remove ' + name + ' from the Keep? ' +
      (deletes
        ? 'Their account on this family server is deleted, with their location history and check-ins. '
          + 'To bring them back you would invite them again.'
        : 'Their location history is deleted too.') +
      (rotates ? ' Your invite code changes, so any invite you’ve sent stops working.' : '') +
      ' This can’t be undone.')) return;
    try {
      const { error } = await S.sb.rpc('remove_member', { p_member_id: id });
      if (error) throw error;
      S.members = S.members.filter(m => m.id !== id);
      renderMembers(); renderPins();
      if (rotates) S.keepCode = '';
      toast('Removed ' + name + (rotates ? '. Your invite code has changed.' : ''), 'ok');
    } catch (e) { toast(mapRpcError(e), 'err'); }
  }

  // ── INSTALL PROMPT ─────────────────────────────────────────────
  async function installPWA() {
    if (!S.deferredPrompt) return;
    S.deferredPrompt.prompt();
    await S.deferredPrompt.userChoice;
    S.deferredPrompt = null;
    $('install-banner')?.classList.remove('on');
  }

  function dismissInstall() {
    $('install-banner')?.classList.remove('on');
  }

  // ── EVENT DISPATCH ─────────────────────────────────────────────
  const ACTIONS = {
    'auth-tab-in': () => authTab('in'),
    'auth-tab-up': () => authTab('up'),
    'sign-in': signIn,
    'sign-up': signUp,
    'sign-out': signOut,
    'keep-tab-cr': () => keepTab('cr'),
    'keep-tab-jo': () => keepTab('jo'),
    'create-keep': createKeep,
    'join-keep': joinKeep,
    'join-paste': joinPaste,
    'open-invite': openInvite,
    'close-invite': closeInvite,
    'connect-scan': connectFromScan,
    'connect-paste-go': connectFromPaste,
    'connect-paste-clip': connectFromClipboard,
    'pv-start': pvStart,
    'pv-signup': () => openExternal(SUPABASE_SIGNUP_URL),
    'pv-have-account': () => pvPanel('token'),
    'pv-open-tokens': () => openExternal(SUPABASE_TOKENS_URL),
    'pv-token-go': pvTokenGo,
    'pv-start-over': pvStartOver,
    'pv-create': pvCreate,
    'pv-retry': pvRetry,
    'pv-back': pvBack,
    'pv-cancel': pvCancel,
    'pv-finish': pvFinish,
    'server-update': pvStartUpdate,
    // A full reload re-runs the schema check, which is what lets someone on
    // the "needs updating" screen straight in, and refreshes every gate.
    'pv-updated-done': () => location.reload(),
    'leave-keep': leaveKeep,
    'disconnect-backend': disconnectBackend,
    'close-disc': closeDisconnectSheet,
    'copy-disc-link': copyReconnectLink,
    'share-disc-link': shareReconnectLink,
    'disc-go': disconnectFromSheet,
    'open-setup': openSetup,
    'close-setup': closeSetup,
    'setup-fix-location': setupFixLocation,
    'setup-fix-background': setupFixBackground,
    'setup-fix-battery': setupFixBattery,
    'setup-fix-activity': setupFixActivity,
    'setup-fix-notifications': setupFixNotifications,
    'rotate-code': rotateCode,
    'share-invite': shareInvite,
    'pause-me': (t) => pauseMe(t),
    'resume-me': () => resumeMe(true),
    'set-member-role': (t) => setMemberRole(t),
    'set-member-type': (t) => setMemberType(t),
    'close-role-notice': closeRoleNotice,
    'open-delete-account': openDeleteAccount,
    'close-delete-account': closeDeleteAccount,
    'delete-account-go': deleteAccountGo,
    'signups-set': (t) => setSignups(t),
    'pending-check': () => pendingPoll(true),
    'pending-cancel': cancelPending,
    'approve-member': (t) => approveMember(t),
    'decline-member': (t) => declineMember(t),
    'delete-child': (t) => deleteChildAccount(t),
    'delete-ask': deleteAsk,
    'toggle-approval': (t) => toggleApproval(t),
    'auth-tab-reset': () => authTab('reset'),
    'reset-go': resetGo,
    'reset-owner': pvStartRecover,
    'pv-recover-signin': pvRecoverSignIn,
    'issue-reset': (t) => issueReset(t),
    'rcode-share': shareRcode,
    'close-rcode': closeRcode,
    'open-change-password': openChangePassword,
    'close-change-password': closeChangePassword,
    'change-password-go': changePasswordGo,
    'remove-member': (t) => removeMember(t),
    'open-profile-edit': (t) => openProfileEditor(t),
    'save-profile': saveProfile,
    'cancel-profile': cancelProfile,
    'edit-family-name': editFamilyName,
    'save-family-name': saveFamilyName,
    'cancel-family-name': cancelFamilyName,
    'map-zoom-in': () => mapZoom(1),
    'map-zoom-out': () => mapZoom(-1),
    'map-center': mapCenter,
    'trigger-sos': triggerSOS,
    'cancel-sos': cancelSOS,
    'reload': () => location.reload(),
    'install-pwa': installPWA,
    'dismiss-install': dismissInstall,
    'focus-member': (t) => focusMember(t.dataset.id),
    'pin-click': (t) => pinClick(t.dataset.id),
    'clear-trail': clearTrail,
    'pick-avatar': (t) => pickAv(t, t.dataset.avatar),
    's-tab': (t) => sTab(t.dataset.tab, t),
    'mob-nav': (t) => mobNav(t.dataset.nav, t),
    'tl-member': (t) => { S.tlMemberId = t.dataset.id; renderTlMembers(); loadTimeline(); },
    'tl-day': (t) => { S.tlDayOffset = Number(t.dataset.off) || 0; renderTlDays(); loadTimeline(); },
    'tl-trip': (t) => showTripOnMap(Number(t.dataset.idx)),
    'tl-stay': (t) => focusStayPlace(t.dataset.place),
    'add-place-here': addPlaceAtMyLocation,
    'add-place-for-member': (t) => addPlaceAtMember(t.dataset.id),
    'save-place': savePlaceFromForm,
    'cancel-place': cancelPlaceEdit,
    'edit-place': (t) => editPlace(t.dataset.id),
    'delete-place': (t) => deletePlace(t.dataset.id),
    'open-settings': openSettings,
    'close-settings': closeSettings,
    'accept-terms': acceptTerms,
    'decline-terms': declineTerms,
    'open-terms': () => openExternal(TERMS_URL),
    'open-privacy': () => openExternal(PRIVACY_URL),
    'sos-navigate': (t) => sosNavigate(t),
    'sos-copy': (t) => sosCopy(t),
    'place-notify': (t) => openPlaceNotify(t.dataset.id),
    'close-place-notify': closePlaceNotify,
    'toggle-place-notify': (t) => togglePlaceNotify(t, t.dataset.id),
    'focus-place': (t) => focusPlace(t.dataset.id),
    'place-click': (t) => placeClick(t.dataset.id),
    'pick-place-icon': (t) => pickPlaceIcon(t, t.dataset.icon),
    'toggle-notify': (t) => toggleNotify(t),
    'set-track-mode': (t) => applyTrackingMode(t.dataset.mode),
    'toggle-diag': (t) => toggleDiag(t),
    'refresh-diag': renderDiagnostics,
    'share-diag': shareDiagnostics,
    'refresh-fix': () => onResume()
  };

  function bindEvents() {
    document.addEventListener('click', (e) => {
      const target = e.target.closest('[data-action]');
      if (!target) return;
      const handler = ACTIONS[target.dataset.action];
      if (handler) handler(target);
    });

    $('si-p')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') signIn(); });
    $('su-p')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') signUp(); });
    $('jo-code')?.addEventListener('input', (e) => {
      const v = e.target.value;
      // A whole invite link pasted where the code goes. Before upper-casing:
      // the link's server address and key are case-sensitive.
      if (/[#/:]/.test(v)) { takeInviteLink(v.trim()); return; }
      e.target.value = v.toUpperCase();
    });

    // Place editor: live-update the radius label and redraw the map
    // preview ring (once the place is actually saved). Also refresh the
    // coord readout if we regain GPS while the editor is open.
    $('pe-radius')?.addEventListener('input', (e) => {
      const v = Number(e.target.value) || 100;
      S.placeRadius = v;
      const lbl = $('pe-radius-lbl');
      if (lbl) lbl.textContent = String(v);
      renderOverlapNote();
      scheduleDraw();
    });

    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      S.deferredPrompt = e;
      setTimeout(() => $('install-banner')?.classList.add('on'), 4000);
    });
    window.addEventListener('appinstalled', () => {
      $('install-banner')?.classList.remove('on');
      S.deferredPrompt = null;
    });

    // The connection is back: retry an unsent SOS immediately rather than
    // waiting out the backoff.
    window.addEventListener('online', () => { if (_sosPending) sendPendingSos(); });

    window.addEventListener('beforeunload', () => {
      if (S.myId) {
        try { S.sb.from('keep_members').update({ online: false }).eq('id', S.myId); }
        catch (_) {}
      }
    });
  }

  // ── NATIVE CHROME ──────────────────────────────────────────────
  // The system bars sit over white app chrome, so their icons have to be
  // dark to be visible at all.
  //
  // ⚠ Capacitor's Style names describe the BACKGROUND, not the icons:
  // 'DARK' means "light text for dark backgrounds". This asked for 'DARK'
  // — i.e. white icons — which was invisible against the white bar once
  // Android 16 forced edge-to-edge. 'LIGHT' is the one that gives dark
  // text on a light background.
  //
  // The same intent is set on AppTheme.NoActionBar so it holds from the
  // first frame; this call is what keeps it after the plugin touches the
  // window, and what covers pre-Android-16 devices.
  //
  // setBackgroundColor is a no-op from API 35 (the platform ignores
  // setStatusBarColor under edge-to-edge) but still applies below that.
  // It was #2e1f0a — a dark brown that matched nothing; the comment
  // claimed it came from the PWA theme-color, which is #0E7C7B. Neither
  // is right here: the bar sits against the app surface, so it is
  // --surface, and old and new Androids now agree.
  async function configureNativeChrome() {
    if (!isNative()) return;
    const SB = window.Capacitor.Plugins && window.Capacitor.Plugins.StatusBar;
    if (!SB) return;
    try { await SB.setOverlaysWebView({ overlay: false }); } catch (_) {}
    try { await SB.setBackgroundColor({ color: '#FAFBFC' }); } catch (_) {}
    try { await SB.setStyle({ style: 'LIGHT' }); } catch (_) {}
  }

  // Build a localStorage-shaped async adapter backed by Capacitor's
  // Preferences plugin, which writes to SharedPreferences on Android
  // and NSUserDefaults on iOS. WebView localStorage on Android is
  // surprisingly fragile — OEMs evict it under memory pressure, "clear
  // cache" wipes it, and some Samsung firmwares clear it after long
  // idle periods. The result was users having to re-authenticate
  // every few weeks. SharedPreferences only gets cleared on app
  // uninstall or explicit "Clear data", which is exactly the
  // durability we want for the auth session.
  //
  // The first getItem call for any key also migrates from localStorage
  // if a session is already there — that way the upgrade from v1.5
  // doesn't force a re-login.
  //
  // Web / PWA path returns plain window.localStorage; nothing to do.
  function buildAuthStorage() {
    const Prefs = window.Capacitor?.Plugins?.Preferences;
    if (!Prefs) return window.localStorage;
    return {
      async getItem(key) {
        try {
          const { value } = await Prefs.get({ key });
          if (value != null) return value;
        } catch (_) {}
        // One-time migration from WebView localStorage on first read
        // post-upgrade. supabase-js looks up the session under
        // `sb-<ref>-auth-token` on every page load, so this triggers
        // exactly when we need it to.
        const ls = (() => {
          try { return window.localStorage?.getItem(key) ?? null; }
          catch (_) { return null; }
        })();
        if (ls != null) {
          try { await Prefs.set({ key, value: ls }); } catch (_) {}
          try { window.localStorage.removeItem(key); } catch (_) {}
          return ls;
        }
        return null;
      },
      async setItem(key, value) {
        try { await Prefs.set({ key, value }); } catch (_) {}
      },
      async removeItem(key) {
        try { await Prefs.remove({ key }); } catch (_) {}
      }
    };
  }

  // ── CONNECT (first run: point the app at a family server) ──────
  // A pending invite code carried in the setup link, applied once the
  // user reaches the join screen so they don't have to retype it.
  let _pendingJoinCode = null;

  // A setup link that arrived before boot() worked out whether this device
  // already has a backend, plus the handler that will deal with it once it
  // has. See bindSetupLinkHandler / drainSetupLink.
  let _pendingSetupUrl = null;
  let _setupLinkHandler = null;
  let _bootResolved = false;

  function setConnectErr(msg) {
    const el = $('connect-err');
    if (!el) return;
    el.textContent = msg || '';
    el.style.display = msg ? 'block' : 'none';
  }

  // Validate a candidate backend before storing it, so a typo'd or dead
  // link fails here with a clear message instead of leaving the app
  // permanently pointed at nothing.
  async function verifyBackend(cfg) {
    const url = cfg.url.replace(/\/+$/, '') + '/auth/v1/health';
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 10000);
    try {
      const r = await fetch(url, { headers: { apikey: cfg.anonKey }, signal: ctl.signal });
      return r.ok || r.status === 401;   // 401 still proves it's a Supabase project
    } catch (_) {
      return false;
    } finally { clearTimeout(t); }
  }

  // Is this error "the function isn't there" as opposed to "I couldn't
  // reach the server"? PostgREST reports a missing RPC as PGRST202
  // ("Could not find the function … in the schema cache"), NOT Postgres's
  // own 42883 — both are accepted here because the RPC can also be
  // reached directly.
  function isMissingDbObject(error) {
    const code = (error && error.code) || '';
    if (code === 'PGRST202' || code === '42883' || code === '42P01') return true;
    return /does not exist|could not find the function/i.test((error && error.message) || '');
  }

  // A missing COLUMN, which is a different question from the above and
  // deliberately not folded into it: isMissingDbObject is what decides
  // "this database predates the version marker", and a missing column
  // reaching that path would report a modern database as pre-v12.
  function isMissingColumn(error) {
    const code = (error && error.code) || '';
    if (code === 'PGRST204' || code === '42703') return true;
    return /column .* does not exist|could not find the '.*' column/i
      .test((error && error.message) || '');
  }

  // Read the database's schema version.
  //
  // Returns { version, minApp } when it positively determined one, or
  // NULL when it could not tell. The distinction is the whole point:
  //
  //   * A missing function is not a failure, it is the answer. Every
  //     database provisioned before v12 lacks it, so absence means
  //     SCHEMA_PRE_META — a known version.
  //   * A genuine outage — offline, project asleep, DNS, 5xx, a bad key —
  //     means we learned NOTHING. Reporting that as a version would
  //     render a train tunnel as "your family's server needs updating":
  //     confident, wrong, and unactionable, since no amount of the owner
  //     running migrations will fix it.
  //
  // Collapsing the two was harmless while NEEDS_SCHEMA equalled
  // SCHEMA_PRE_META (nothing could fail the comparison) and became a bug
  // the moment a release raised the bar. Keep them apart.
  async function readSchemaVersion() {
    try {
      const { data, error } = await S.sb.rpc('roamkeep_schema_version');
      if (error) {
        if (isMissingDbObject(error)) {
          return { version: SCHEMA_PRE_META, minApp: 0 };
        }
        console.warn('schema version unreadable', error.code || '', error.message || '');
        return null;
      }
      const row = Array.isArray(data) ? data[0] : data;
      // Present but empty/garbled: the table exists and says nothing
      // useful. Treat as unknown rather than inventing a number.
      if (!row || typeof row.schema_version !== 'number') return null;
      return { version: row.schema_version, minApp: row.min_app_build || 0 };
    } catch (e) {
      console.warn('schema version check threw', e);
      return null;
    }
  }

  // Our own build number, for the advisory min_app_build banner.
  // Native only — the PWA has no build number and is always current,
  // because it is served fresh rather than installed.
  async function currentAppBuild() {
    if (!isNative()) return null;
    try {
      const App = window.Capacitor.Plugins && window.Capacitor.Plugins.App;
      if (!App || !App.getInfo) return null;
      const info = await App.getInfo();
      const b = parseInt(info && info.build, 10);
      return isNaN(b) ? null : b;
    } catch (_) { return null; }
  }

  // Blocks startup when the database is older than this build needs.
  // Returns true when it is safe to carry on.
  async function checkSchemaCompatible() {
    const info = await readSchemaVersion();

    // Never block on ignorance. If we could not read a version, carry on
    // — the app then fails, if at all, at the call that actually needs
    // the missing thing, which is a smaller and more honest failure than
    // telling a family their server is broken because a tunnel ate the
    // request.
    if (!info) return true;

    const { version, minApp } = info;
    S.schemaVersion = version;

    if (version < NEEDS_SCHEMA) {
      const el = $('outdated-detail');
      if (el) {
        el.textContent = 'This app needs database version ' + NEEDS_SCHEMA +
          '. Your family’s server is on version ' + version + '.';
      }
      show('s-outdated');
      return false;
    }

    // The other direction, and deliberately advisory. A hard block here
    // could strand a family whose Play update hasn't rolled out yet, and
    // unlike the schema direction there is nothing their owner can do
    // about it. An installed app that refuses can never be talked out of
    // refusing by a later database change — the decision lives in the
    // binary — so keep the database's power over installed apps to a
    // banner.
    const build = await currentAppBuild();
    const banner = $('update-banner');
    if (banner) {
      const stale = !!(minApp && build !== null && build < minApp);
      banner.style.display = stale ? 'block' : 'none';
    }
    return true;
  }

  // Tell the database its own URL, so the webhook triggers can reach the
  // Edge Functions. Only the owner can, only when it isn't already set,
  // and the RPC re-checks both — this is a convenience, not the authority.
  //
  // Exists because a family who upgraded by pasting schema.sql into the
  // dashboard never told the database its project URL, and without it
  // their check-in and place webhooks silently no-op.
  async function ensureProjectUrl() {
    if (!S.sb || !SB_URL) return;
    try {
      await S.sb.rpc('set_project_url', { p_url: SB_URL.replace(/\/+$/, '') });
    } catch (_) {
      // Older database without the RPC, or not the owner. Both fine.
    }
  }

  /**
   * Show the terms and wait for an answer. Resolves true once accepted.
   *
   * Placed BEFORE the sign-in screen, so agreement comes before the app
   * asks for an email address — not after, and nowhere near the setup
   * sheet. Interleaving it with the permission flow would put a second
   * dialog on top of the prominent-disclosure sheet, which is the exact
   * ordering this codebase has had to fix three times.
   */
  // The cog sheet. Contents are static markup; the only state it needs is
  // whatever the blocks inside already manage for themselves, so opening
  // it just refreshes the two values that can go stale while it is shut.
  function openSettings() {
    const host = $('backend-host');
    if (host) {
      try { host.textContent = new URL(SB_URL).host; }
      catch (_) { host.textContent = SB_URL; }
    }
    const td = $('set-terms-date');
    if (td) td.textContent = TERMS_DATE;
    const pd = $('set-privacy-date');
    if (pd) pd.textContent = PRIVACY_DATE;
    // Owner-only, and ownership can change while the app is open — so
    // this is re-evaluated on every open rather than once at launch.
    // renderFamilyNameSetting already owns that rule; don't restate it.
    renderFamilyNameSetting();
    // Same reasoning, and the same reason it is not enough to render this
    // once: the last owner leaving is exactly the state that changes under
    // you while the sheet is shut.
    renderLeaveKeep();
    renderServerSetting();
    renderApprovalSetting();
    renderSignupsSetting();

    closeDrawer();
    const sheet = $('settings-sheet');
    const scrim = $('settings-scrim');
    showSheet(sheet);
    if (scrim) scrim.classList.add('on');
    document.body.classList.add('sheet-open');
  }

  /**
   * Settings → Family server: its version, and — when it is behind what this
   * build ships — an Update button for owners on the app, or the names of
   * the people who can update it for everyone else.
   *
   * Owners only, because the button is only useful to whoever holds the
   * family's Supabase account, and in practice that is an owner. The server
   * itself does not care: the token is the authority (see pvStartUpdate).
   */
  function renderServerSetting() {
    const ver = S.schemaVersion;
    const behind = ver != null && ver < SHIPPED_SCHEMA;
    const v = $('backend-version');
    if (v) {
      v.textContent = ver == null ? 'Version unknown'
        : 'Version ' + ver + (behind ? ' · an update is available' : ' · up to date');
    }
    const here = isNative() && !!window.Capacitor?.Plugins?.CapacitorHttp && !!currentProjectRef();
    const owner = amOwner();
    const btn = $('server-update-btn');
    if (btn) {
      // Behind: Update. Current, or unreadable: the same run as a repair.
      btn.style.display = owner && here ? 'block' : 'none';
      btn.textContent = behind ? 'Update your family server' : 'Check and repair';
    }
    const ask = $('server-update-ask');
    if (ask) {
      // Who a member asks: only owners can run an update or a repair.
      const names = S.members.filter((m) => m.role === 'owner').map((m) => m.name);
      const who = names.length > 1
        ? names.slice(0, -1).join(', ') + ' or ' + names[names.length - 1]
        : names[0] || 'whoever set up your Keep';
      let txt = '';
      if (!behind && owner && here) {
        txt = 'If notifications or saved places stop reaching phones, Check and repair re-installs ' +
          'what keeps them working. Safe to run any time.';
      } else if (!behind && !owner && ver != null) {
        // Members are usually the ones who notice when notifications stop,
        // and the answer is an owner's Check and repair.
        txt = 'If notifications or saved places stop reaching phones, ask ' + who +
          ' to run Check and repair from Settings.';
      } else if (behind && !owner) {
        txt = 'Newer features need it. Ask ' + who + ' to update it from Settings.';
      } else if (behind && !here) {
        txt = isNative()
          ? 'This server can’t be updated from the app. The owner guide explains how to update it by hand.'
          : 'Update it from the Roamkeep Android app.';
      }
      ask.textContent = txt;
      ask.style.display = txt ? 'block' : 'none';
    }
  }

  function closeSettings() {
    const sheet = $('settings-sheet');
    const scrim = $('settings-scrim');
    if (sheet) sheet.classList.remove('open', 'half', 'full');
    if (scrim) scrim.classList.remove('on');
    document.body.classList.remove('sheet-open');
  }

  /** Open a published page in the system browser, not the WebView — the
   *  app's own WebView has no chrome to get back from. */
  function openExternal(url) {
    try { window.open(url, '_blank', 'noopener'); }
    catch (_) { window.location.href = url; }
  }

  function askTerms() {
    return new Promise((resolve) => {
      const d = $('terms-date');
      if (d) d.textContent = TERMS_DATE;
      const pd = $('privacy-date');
      if (pd) pd.textContent = PRIVACY_DATE;
      const t = $('terms-link');
      if (t) t.href = TERMS_URL;
      const p = $('privacy-link');
      if (p) p.href = PRIVACY_URL;
      _termsResolve = resolve;
      show('s-terms');
    });
  }

  let _termsResolve = null;

  async function acceptTerms() {
    await saveTermsAccepted();
    const done = _termsResolve;
    _termsResolve = null;
    if (done) done(true);
  }

  // Declining is a real answer, so it gets a real outcome rather than a
  // disabled button: the app closes. Nothing is deleted — reopening asks
  // again, and a family member who wants to read the full terms first can
  // do exactly that.
  function declineTerms() {
    const App = window.Capacitor?.Plugins?.App;
    if (isNative() && App && App.exitApp) {
      try { App.exitApp(); return; } catch (_) {}
    }
    const note = $('terms-declined');
    if (note) note.style.display = 'block';
  }

  /**
   * Show the destination and get a yes before adopting it.
   *
   * A setup link decides where a family's location data goes, and until now
   * nothing ever showed the person where that was. The link format accepts
   * any https host on purpose — self-hosters need that — so the only thing
   * standing between a tapped link and a stranger's server is this prompt.
   *
   * `confirm()` rather than a bespoke screen, matching disconnectBackend(),
   * which asks the mirror-image question the same way.
   */
  function confirmBackend(cfg) {
    let host;
    try { host = new URL(cfg.url).host; } catch (_) { host = cfg.url; }
    const odd = !/\.supabase\.co$/i.test(host);
    return confirm(
      'Connect this device to:\n\n' + host + '\n\n' +
      (odd
        ? 'This is NOT a supabase.co address. Only continue if you set up '
          + 'this server yourself.\n\n'
        : '') +
      'Your location will be sent to this server. Only continue if you '
      + 'recognise it.'
    );
  }

  async function applySetupConfig(cfg, opts) {
    setConnectErr('');
    if (!confirmBackend(cfg)) return false;
    const btnIds = ['connect-scan', 'connect-paste-go'];
    btnIds.forEach(id => { const b = $(id); if (b) b.disabled = true; });
    try {
      setMsg('Checking that server…');
      const ok = await verifyBackend(cfg);
      if (!ok) {
        setConnectErr('Couldn’t reach that family server. Check the link and your connection, then try again.');
        return false;
      }
      await saveBackendConfig(cfg);
      if (cfg.code) _pendingJoinCode = cfg.code;
      await startWithBackend(cfg);
      // A link with a join code is an invite, and someone being invited
      // almost never has an account on this server yet.
      if (cfg.code && $('s-auth')?.classList.contains('on')) authTab('up');
      return true;
    } catch (e) {
      setConnectErr('Something went wrong: ' + (e.message || e));
      return false;
    } finally {
      btnIds.forEach(id => { const b = $(id); if (b) b.disabled = false; });
    }
  }

  async function connectFromPaste() {
    const el = $('connect-link');
    const cfg = parseSetupLink(el && el.value);
    if (!cfg) {
      setConnectErr('That doesn’t look like a Roamkeep setup link.');
      return;
    }
    await applySetupConfig(cfg);
  }

  // One tap for the commonest first run: the invite link was opened on a
  // phone without Roamkeep, the landing page copied it on the way to Google
  // Play, and here it is on the clipboard. Read only when tapped — never
  // proactively, which Android would announce with a "pasted from your
  // clipboard" notice for no reason the person could see.
  async function connectFromClipboard() {
    setConnectErr('');
    const text = await readClipboardText();
    if (text == null) {
      setConnectErr('Couldn’t read the clipboard. Paste the link into the box below instead.');
      return;
    }
    const cfg = parseSetupLink(text);
    if (!cfg) {
      setConnectErr('There’s no Roamkeep invite on your clipboard. Open the invite link again, or paste it into the box below.');
      return;
    }
    const el = $('connect-link');
    if (el) el.value = text.trim();
    await applySetupConfig(cfg);
  }

  async function connectFromScan() {
    const Scanner = window.Capacitor?.Plugins?.BarcodeScanner;
    if (!Scanner) {
      setConnectErr('QR scanning isn’t available on this device. Paste the link instead.');
      return;
    }
    try {
      // scan() hands off to Google's code scanner, which owns the camera
      // and its permission prompt — so we deliberately don't gate on our
      // own permission check here (doing so would block a flow that
      // actually works). It needs the ML Kit barcode module, which Play
      // Services fetches on demand — but on a device where Play Services
      // can't deliver it (some tablets), isSupported() is false and scan()
      // would just reject into nothing. Check first and point at the paste
      // fallback rather than leaving a dead-looking button.
      const sup = await Scanner.isSupported();
      if (sup && sup.supported === false) {
        setConnectErr('QR scanning isn’t available on this device. Paste the link instead.');
        return;
      }
      const res = await Scanner.scan();
      const raw = res && res.barcodes && res.barcodes[0] && res.barcodes[0].rawValue;
      const cfg = parseSetupLink(raw);
      if (!cfg) { setConnectErr('That QR code isn’t a Roamkeep setup link.'); return; }
      await applySetupConfig(cfg);
    } catch (e) {
      // A user-cancelled scan also rejects — stay quiet for that. Anything
      // else is a genuine failure (e.g. the scanner module never loaded),
      // so surface it and steer the user to the paste fallback.
      const msg = '' + (e && (e.message || e.code || ''));
      if (/cancel/i.test(msg)) { console.info('scan cancelled', e); return; }
      console.warn('scan failed', e);
      setConnectErr('Couldn’t open the QR scanner. Paste the setup link instead.');
    }
  }

  // Setup links can also arrive as a deep link (Android App Link or the
  // custom scheme) while the app is already installed — including when it
  // is already connected, which is how a second family member joins.
  function bindSetupLinkHandler() {
    const App = window.Capacitor?.Plugins?.App;
    const handle = async (url) => {
      // Hold anything that arrives before boot() has decided whether this
      // device already has a backend. The listener has to be registered
      // early or a cold-start intent is dropped, but until loadBackendConfig
      // has returned, S.sb is null on a device that IS connected — and the
      // branch below would then treat the link as a first run and apply it.
      if (!_bootResolved) { _pendingSetupUrl = url; return; }
      const cfg = parseSetupLink(url);
      if (!cfg) return;
      if (S.sb) {
        // Already connected. Switching backends would strand the current
        // session, so only take the invite code and let them join.
        if (cfg.url.replace(/\/+$/, '') === SB_URL) {
          if (cfg.code) rememberInvite(cfg.code);
          _pendingJoinCode = cfg.code;
          applyPendingJoinCode();
          toast('Invite code filled in', 'ok');
        } else {
          toast('That link is for a different family server. Disconnect first to switch.', 'err');
        }
        return;
      }
      await applySetupConfig(cfg);
    };
    _setupLinkHandler = handle;
    if (App && typeof App.addListener === 'function') {
      try { App.addListener('appUrlOpen', (e) => handle(e && e.url)); } catch (_) {}
    }
    // PWA: the link was opened in the browser, so the fragment is right here.
    if (!isNative() && location.hash && location.hash.length > 3) {
      handle(location.href);
    }
  }

  // Boot has decided; release anything the handler above parked.
  function drainSetupLink() {
    _bootResolved = true;
    const url = _pendingSetupUrl;
    _pendingSetupUrl = null;
    if (url && _setupLinkHandler) _setupLinkHandler(url);
  }

  /**
   * The Create / Join screen. A device that arrived on an invite is joining
   * a family that already exists on this server, so it is offered Join
   * only, with that invite's code filled in. That holds after a reload, an
   * owner's removal or a declined request too: the code used to live only
   * in memory, so by then it was gone and the screen opened on Create, which
   * on someone else's family server is never what the person wants.
   *
   * A device set up with no invite (phone setup, the wizard's first link)
   * keeps both tabs: the first person on a new server creates the Keep.
   */
  function showKeepScreen() {
    initAvPickers();
    const code = _pendingJoinCode || S.inviteCode;
    _pendingJoinCode = null;
    const invited = !!code;
    // Whoever built this server, straight after making their account: there
    // is no Keep on it to join yet.
    const founder = !invited && !!S.founder;
    const tabs = document.querySelector('#s-keep .tabs');
    if (tabs) tabs.style.display = invited || founder ? 'none' : '';
    const sub = $('keep-sub');
    if (sub) {
      sub.textContent = invited ? 'Join your family’s Keep'
        : founder ? 'Name your family’s Keep. You’ll be its owner.'
        : 'Create a Keep or join your family’s';
    }
    show('s-keep');
    keepTab(invited ? 'jo' : 'cr');
    if (code) { const f = $('jo-code'); if (f) f.value = code; }
  }

  // The invite's code, kept with this device's server so it outlives the
  // page (saveBackendConfig).
  function rememberInvite(code) {
    if (!code) return;
    S.inviteCode = code;
    saveBackendConfig({ url: SB_URL, anonKey: SB_KEY, code });
  }

  /**
   * An invite link pasted where the join code goes, or read from the
   * clipboard by the Paste button: take the code out of it. Only for this
   * server; a link to another one would mean disconnecting first.
   */
  function takeInviteLink(text) {
    const f = $('jo-code');
    const cfg = parseSetupLink(text);
    if (!cfg) {
      if (f) f.value = '';
      setErr('keep-err', 'That isn’t a Roamkeep invite link. Paste the link itself, or type the family code.');
      return false;
    }
    if (cfg.url.replace(/\/+$/, '') !== SB_URL) {
      if (f) f.value = '';
      setErr('keep-err', 'That invite is for a different family server. To join it, tap Use a different family server below, then open the invite again.');
      return false;
    }
    if (!cfg.code) {
      if (f) f.value = '';
      setErr('keep-err', 'That link has no family code in it. Ask for an invite from the family’s app (the share button at the top).');
      return false;
    }
    if (f) f.value = cfg.code;
    setErr('keep-err', '');
    rememberInvite(cfg.code);
    return true;
  }

  async function joinPaste() {
    const text = await readClipboardText();
    if (text == null) {
      setErr('keep-err', 'Couldn’t read the clipboard. Paste the link into the family code box instead.');
      return;
    }
    takeInviteLink(text.trim());
  }

  // Prefill the join-code field once the join screen exists.
  function applyPendingJoinCode() {
    if (!_pendingJoinCode) return;
    const el = $('jo-code');
    if (!el) return;
    el.value = _pendingJoinCode;
    _pendingJoinCode = null;
    const jo = document.querySelector('[data-action="keep-tab-jo"]');
    if (jo) jo.click();
  }

  // ── PHONE SETUP: "Set up a new family" ─────────────────────────
  //
  // Creates a family's own Supabase project from this phone, with the same
  // engine the desktop wizard runs (cli/src/engine.js), bundled by build.js
  // into provision.js together with db/schema.sql and the Edge Function
  // sources — and loaded only when someone opens setup.
  //
  // Android only. The Supabase Management API answers browsers from
  // supabase.com alone (CORS), and Capacitor's native HTTP is not a
  // browser. A web provisioner would need a server of ours holding owners'
  // tokens, which is the one thing Roamkeep must never have.
  //
  // THE TOKEN can do anything to the owner's Supabase account, so it is
  // handled like nothing else in this app:
  //   • it lives in one closure (PV.api) for the length of setup and is
  //     never written anywhere — not Preferences, not PrefsStore, not the
  //     journal, not a log line;
  //   • it goes to api.supabase.com and nowhere else (pvHttp refuses);
  //   • it is dropped on success, on leaving setup, and when the app goes
  //     to the background while setup is NOT running. While it IS running
  //     it is kept until the run ends: dropping it mid-run would strand a
  //     half-made project for the sake of a few seconds;
  //   • the last screen tells the person to delete it.
  // Capacitor logs every plugin call's arguments in DEBUG builds, the
  // Authorization header included; release builds (sideload and Play) do
  // not. Never set up a real family from a debug build.
  //
  // RESUMING. Only {ref, at} is stored (rk_provision), the moment the
  // project exists. Every later step is idempotent, so resuming is asking
  // for a token again and running the whole list against that project.
  const PROVISION_STORE_KEY = 'rk_provision';
  const SUPABASE_SIGNUP_URL = 'https://supabase.com/dashboard/sign-up';
  const SUPABASE_TOKENS_URL = 'https://supabase.com/dashboard/account/tokens';

  // Every Supabase region, not a short list: a family in Toronto or
  // Stockholm should not have to keep its locations in Virginia or Frankfurt.
  const PROVISION_REGIONS = [
    ['ap-southeast-2', 'Sydney, Australia'],
    ['ap-southeast-1', 'Singapore'],
    ['ap-northeast-1', 'Tokyo, Japan'],
    ['ap-northeast-2', 'Seoul, South Korea'],
    ['ap-south-1', 'Mumbai, India'],
    ['eu-west-1', 'Ireland'],
    ['eu-west-2', 'London, UK'],
    ['eu-west-3', 'Paris, France'],
    ['eu-central-1', 'Frankfurt, Germany'],
    ['eu-central-2', 'Zurich, Switzerland'],
    ['eu-north-1', 'Stockholm, Sweden'],
    ['ca-central-1', 'Montréal, Canada'],
    ['us-east-1', 'North Virginia, USA'],
    ['us-east-2', 'Ohio, USA'],
    ['us-west-1', 'North California, USA'],
    ['us-west-2', 'Oregon, USA'],
    ['sa-east-1', 'São Paulo, Brazil']
  ];

  // What the person sees, mapped onto the engine's step ids. 'create' and
  // 'start' come before the engine's list (a resumed run has done the
  // first); 'check' comes after it, from this phone, the way the app will.
  const PV_STEPS = [
    { id: 'create', label: 'Creating your family’s server' },
    { id: 'start', label: 'Starting the database', sub: 'Usually two or three minutes' },
    { id: 'install', label: 'Installing Roamkeep', engine: ['extensions', 'schema', 'verify'] },
    { id: 'signin', label: 'Setting up sign-in', engine: ['auth'] },
    { id: 'notify', label: 'Connecting notifications', engine: ['webhook', 'functions', 'probe'] },
    { id: 'open', label: 'Opening it to your family for 7 days', engine: ['signups', 'key'] },
    { id: 'check', label: 'Checking this phone can reach it' }
  ];

  // Updating an existing family's server: the same screen and token rules,
  // the engine's upgradeSteps(). 'find' (is this a server we may update,
  // and on what version?) comes first; 'check' last, as for setup.
  const PV_UPDATE_STEPS = [
    { id: 'find', label: 'Checking your family’s server' },
    { id: 'install', label: 'Updating the database', engine: ['extensions', 'schema', 'verify'] },
    { id: 'notify', label: 'Updating notifications', engine: ['webhook', 'functions', 'probe'] },
    { id: 'signups', label: 'Checking who can create accounts', engine: ['signups'] },
    { id: 'check', label: 'Checking this phone can reach it' }
  ];

  // Check and repair: the same steps, on a server that is already current.
  // Every one is idempotent, so re-running them re-installs whatever has
  // gone missing — a deleted function, a broken trigger, an unset project
  // URL — which is the usual story behind "notifications stopped".
  const PV_REPAIR_STEPS = [
    { id: 'find', label: 'Checking your family’s server' },
    { id: 'install', label: 'Re-applying the database', engine: ['extensions', 'schema', 'verify'] },
    { id: 'notify', label: 'Re-installing notifications', engine: ['webhook', 'functions', 'probe'] },
    { id: 'signups', label: 'Checking who can create accounts', engine: ['signups'] },
    { id: 'check', label: 'Checking this phone can reach it' }
  ];

  // An owner's password, set with the Supabase account (pvStartRecover).
  const PV_RECOVER_STEPS = [
    { id: 'find', label: 'Finding your family’s server' },
    { id: 'reset', label: 'Setting your new password' }
  ];

  // The family server's Supabase project ref, when it is a supabase.co
  // project — the only kind the Management API can update.
  function currentProjectRef() {
    const m = /^https:\/\/([a-z0-9]+)\.supabase\.co\/?$/.exec(SB_URL || '');
    return m ? m[1] : null;
  }

  let PV = null;                 // the setup session; null when not in setup
  let _pvLifecycleBound = false;

  const pvSleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // A starting guess from the time zone, never a decision: the list is right
  // there, and somebody may want their data in another jurisdiction.
  function regionForTimeZone(tz) {
    const z = String(tz || '');
    const rules = [
      [/^Australia\/|^Pacific\/(Auckland|Chatham|Fiji|Noumea|Port_Moresby|Guadalcanal|Efate)/, 'ap-southeast-2'],
      [/^Asia\/Tokyo/, 'ap-northeast-1'],
      [/^Asia\/(Seoul|Pyongyang)/, 'ap-northeast-2'],
      [/^Asia\/(Kolkata|Calcutta|Colombo|Dhaka|Kathmandu|Karachi|Thimphu|Dubai|Muscat|Qatar|Bahrain|Kuwait|Riyadh)|^Indian\//, 'ap-south-1'],
      [/^Asia\/(Jerusalem|Tel_Aviv|Beirut|Amman|Damascus|Nicosia|Baghdad|Tehran|Tbilisi|Yerevan|Baku)/, 'eu-central-1'],
      [/^Asia\//, 'ap-southeast-1'],
      [/^Europe\/(London|Guernsey|Jersey|Isle_of_Man)/, 'eu-west-2'],
      [/^Europe\/(Dublin|Lisbon)|^Atlantic\//, 'eu-west-1'],
      [/^Europe\/(Paris|Brussels|Madrid|Monaco|Andorra|Luxembourg)/, 'eu-west-3'],
      [/^Europe\/(Zurich|Vaduz)/, 'eu-central-2'],
      [/^Europe\/(Stockholm|Oslo|Helsinki|Copenhagen|Tallinn|Riga|Vilnius)/, 'eu-north-1'],
      [/^(Europe|Africa)\//, 'eu-central-1'],
      [/^America\/(Sao_Paulo|Argentina|Buenos_Aires|Santiago|Montevideo|Asuncion|Bogota|Lima|Caracas|La_Paz|Guayaquil|Recife|Fortaleza|Bahia|Belem|Manaus)/, 'sa-east-1'],
      [/^America\/(Toronto|Montreal|Halifax|St_Johns|Moncton)/, 'ca-central-1'],
      [/^America\/(Los_Angeles|Tijuana|Vancouver)/, 'us-west-1'],
      [/^America\/(Denver|Phoenix|Boise|Edmonton|Anchorage|Juneau)|^Pacific\/Honolulu/, 'us-west-2'],
      [/^America\/(Chicago|Winnipeg|Regina|Mexico_City|Monterrey)/, 'us-east-2'],
      [/^America\//, 'us-east-1'],
      [/^Pacific\//, 'ap-southeast-2']
    ];
    for (const [re, region] of rules) if (re.test(z)) return region;
    return 'us-east-1';
  }

  async function loadProvisionState() {
    try {
      const Prefs = window.Capacitor?.Plugins?.Preferences;
      const raw = Prefs
        ? (await Prefs.get({ key: PROVISION_STORE_KEY })).value
        : localStorage.getItem(PROVISION_STORE_KEY);
      const st = raw ? JSON.parse(raw) : null;
      return st && /^[a-z0-9]+$/.test(st.ref || '') ? { ref: st.ref, at: st.at || null } : null;
    } catch (_) { return null; }
  }

  // {ref, at} and nothing else. Never the token, never the database password.
  async function saveProvisionState(st) {
    const raw = JSON.stringify({ ref: st.ref, at: st.at });
    try {
      const Prefs = window.Capacitor?.Plugins?.Preferences;
      if (Prefs) await Prefs.set({ key: PROVISION_STORE_KEY, value: raw });
      else localStorage.setItem(PROVISION_STORE_KEY, raw);
    } catch (e) { console.warn('saveProvisionState', e); }
  }

  async function clearProvisionState() {
    try {
      const Prefs = window.Capacitor?.Plugins?.Preferences;
      if (Prefs) await Prefs.remove({ key: PROVISION_STORE_KEY });
      else localStorage.removeItem(PROVISION_STORE_KEY);
    } catch (_) {}
  }

  // Bundles that only some screens need (build.js makes them): loaded on
  // first use, once, as same-origin scripts — which the CSP allows.
  function loadBundle(src, globalName) {
    if (window[globalName]) return Promise.resolve(window[globalName]);
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.onload = () => (window[globalName]
        ? resolve(window[globalName])
        : reject(new Error(src + ' defined nothing')));
      s.onerror = () => reject(new Error(src + ' is missing from this build'));
      document.head.appendChild(s);
    });
  }
  const loadProvisionEngine = () => loadBundle('provision.js', 'RoamkeepProvision');

  /**
   * The engine's transport: Capacitor's native HTTP, which CORS does not
   * apply to. The engine builds every body as a string (multipart included),
   * and CapacitorHttp writes a string body through untouched.
   *
   * Refuses any host but Supabase's, and refuses to carry an Authorization
   * header anywhere but api.supabase.com — the engine only ever adds one
   * there, and this makes that a rule rather than a habit.
   */
  async function pvHttp({ method, url, headers, body }) {
    const Http = window.Capacitor?.Plugins?.CapacitorHttp;
    if (!Http) throw new Error('native HTTP is not available');
    let host = '';
    try { host = new URL(url).host; } catch (_) {}
    if (!/^(api\.supabase\.com|[a-z0-9]+\.supabase\.co)$/.test(host)) {
      throw new Error('refusing to contact ' + (host || url));
    }
    const authed = Object.keys(headers || {}).some((h) => h.toLowerCase() === 'authorization');
    if (authed && host !== 'api.supabase.com') throw new Error('refusing to send the token to ' + host);
    let res;
    try {
      res = await Http.request({
        method, url, headers, data: body,
        connectTimeout: 30000, readTimeout: 180000, responseType: 'text'
      });
    } catch (e) {
      const err = new Error('network: ' + ((e && e.message) || e));
      err.pvNetwork = true;
      throw err;
    }
    const d = res && res.data;
    return {
      status: Number(res && res.status) || 0,
      text: d == null ? '' : typeof d === 'string' ? d : JSON.stringify(d)
    };
  }

  // Never shown and never needed: everything goes through the Management
  // API, not a direct database connection. It can be reset in the Supabase
  // dashboard if anyone ever wants one. A byte is used only below 228, the
  // largest multiple of the 57 characters that fits in one: the remainder
  // of a byte above it would favour the first 28 characters.
  function pvDbPassword() {
    const A = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
    const limit = 256 - (256 % A.length);
    let out = '';
    while (out.length < 32) {
      for (const x of crypto.getRandomValues(new Uint8Array(32))) {
        if (x < limit && out.length < 32) out += A[x % A.length];
      }
    }
    return out;
  }

  async function pvKeepAwake(on) {
    const NG = nativeGeo();
    if (NG && typeof NG.setKeepScreenOn === 'function') {
      try { await NG.setKeepScreenOn({ on: !!on }); } catch (_) {}
    }
  }

  /** The run panel's way out, named the same in the button and the error. */
  function pvLaterLabel() {
    if (!PV || PV.mode !== 'setup') return 'Go back';
    return PV.ref ? 'Finish later' : 'Back';
  }

  function pvErrorText(e, stage) {
    const E = PV && PV.engine;
    if (E && e instanceof E.ApiError) {
      const b = e.body;
      const msg = String(typeof b === 'string' ? b : (b && (b.message || b.error || b.msg)) || '');
      if (e.status === 401) {
        return 'Supabase didn’t accept that token. It may be mistyped, deleted or expired. Create a new one and paste it again.';
      }
      if (e.status === 403) {
        // Scoped tokens: the wrong Resource access, or less than Full access.
        if (stage === 'token') {
          return 'That token can’t create a server. Create one with Resource access set to ' +
            'Organization (select yours) and Permissions set to Full access.';
        }
        return 'Supabase refused this step: the token doesn’t have the access it needs. Tap ' +
          pvLaterLabel() + ', then carry on with a new token that has Permissions set to Full ' +
          'access. Nothing is lost.';
      }
      if (stage === 'create' && /limit|maximum|free project/i.test(msg)) {
        return 'This Supabase account already has its two free projects. Pause or delete one at supabase.com, then tap Try again.';
      }
      if (stage === 'create' && /region/i.test(msg)) {
        return 'Supabase can’t create a project in that region right now. Go back and pick another.';
      }
      if (e.status === 429) return 'Supabase is asking us to slow down. Wait a minute, then tap Try again.';
      if (e.status >= 500) {
        return 'Supabase is having trouble right now (error ' + e.status + '). Wait a minute, then tap Try again. Nothing is lost.';
      }
      return 'Supabase refused (' + e.status + ')' + (msg ? ': ' + msg.slice(0, 160) : '.');
    }
    if (e && e.pvNetwork) return 'Couldn’t reach Supabase. Check your connection, then tap Try again.';
    if (e && e.pvReason === 'newer') {
      return 'Your family’s server (version ' + e.version + ') is newer than this app. Update Roamkeep from Google Play instead.';
    }
    if (e && e.pvReason === 'no-account') {
      return 'There’s no account with that email on your family’s server. Go back, check the address, and try again.';
    }
    if (e && e.pvReason === 'not-roamkeep') {
      return 'That project doesn’t look like a Roamkeep server the app can update. The owner guide explains how to update it by hand.';
    }
    const m = String((e && e.message) || e);
    if (stage === 'start' && /INACTIVE|PAUSED/i.test(m)) {
      return 'That project is paused. Restore it in the Supabase dashboard, then tap Try again.';
    }
    return 'Something went wrong (' + m.slice(0, 160) + '). Tap Try again. Every step is safe to repeat.';
  }

  // The Connect screen's view of setup: offer it on the app, explain its
  // absence on the PWA, and offer to finish one a killed app left behind.
  async function refreshProvisionResume() {
    const native = isNative() && !!window.Capacitor?.Plugins?.CapacitorHttp;
    const st = native ? await loadProvisionState() : null;
    const card = $('connect-resume');
    if (card) card.style.display = st ? 'block' : 'none';
    if (st) {
      const w = $('connect-resume-when');
      if (w) {
        w.textContent = 'You started one' + (st.at ? ' on ' + new Date(st.at).toLocaleString() : '') +
          '. Paste a new access token to finish it. Nothing is lost.';
      }
    }
    const nb = $('connect-new');
    if (nb) nb.style.display = native && !st ? 'block' : 'none';
    const np = $('connect-new-pwa');
    if (np) np.style.display = native ? 'none' : 'block';
  }

  function pvBindLifecycle() {
    if (_pvLifecycleBound) return;
    const App = window.Capacitor?.Plugins?.App;
    if (!App || typeof App.addListener !== 'function') return;
    _pvLifecycleBound = true;
    try {
      App.addListener('appStateChange', (st) => {
        // 4.11.1: remembered as well as acted on. Forgetting the token on the
        // way out only clears what is already there; a token check still
        // waiting on the network would otherwise store it AFTER the app had
        // gone to the background, and keep it there (see pvTokenGo, pvRun).
        _pvBackground = !!(st && st.isActive === false);
        if (_pvBackground) pvForgetToken();
      });
    } catch (_) {}
  }
  let _pvBackground = false;

  // Leaving the app between steps drops the token; a run in progress keeps
  // it until the run ends (see the section header).
  function pvForgetToken() {
    const inp = $('pv-token-inp');
    if (inp) inp.value = '';
    if (!PV || PV.running || !PV.api) return;
    PV.api = null;
    if (PV.panel === 'where' || PV.panel === 'run') {
      pvPanel('token', { root: true });
      setErr('pv-token-err', 'Roamkeep forgot the token when you left the app, to keep it safe. Paste it again to carry on.');
    }
  }

  function pvShow(name) {
    PV.panel = name;
    document.querySelectorAll('#s-provision .pv')
      .forEach((p) => p.classList.toggle('on', p.id === 'pv-' + name));
    if (name === 'token') pvRenderTokenPanel();
    const sc = $('s-provision');
    if (sc) sc.scrollTop = 0;
  }

  function pvPanel(name, opts) {
    if (!PV) return;
    if (opts && opts.root) PV.history = [];
    else if (PV.panel && PV.panel !== name) PV.history.push(PV.panel);
    pvShow(name);
  }

  function pvBack() {
    if (!PV || PV.running) return;
    const prev = PV.history.pop();
    if (!prev) { pvCancel(); return; }
    pvShow(prev);
  }

  function pvRenderTokenPanel() {
    const note = $('pv-resume-note');
    const over = $('pv-start-over');
    const update = !!(PV && PV.mode === 'update');
    const recover = !!(PV && PV.mode === 'recover');
    const resuming = !update && !recover && !!(PV && PV.ref);
    // Creating a project needs an organization-wide token. Updating,
    // repairing or recovering touches one project, so ask for no more.
    const existing = update || recover;
    const scopeOrg = $('pv-scope-org'), scopeProject = $('pv-scope-project'), orgHint = $('pv-org-hint');
    if (scopeOrg) scopeOrg.style.display = existing ? 'none' : '';
    if (scopeProject) scopeProject.style.display = existing ? '' : 'none';
    if (orgHint) orgHint.style.display = existing || resuming ? 'none' : '';
    if (note) {
      note.style.display = update || recover || resuming ? 'block' : 'none';
      if (recover) {
        note.textContent = 'Setting a new password for ' + PV.email + ' on your family’s server (' +
          PV.ref + '). Paste a token from the Supabase account that holds it.';
      } else if (update && PV.repair) {
        note.textContent = 'Checking your family’s server (' + PV.ref + ') and re-installing its ' +
          'database functions and notifications. Nothing your family has saved is touched. ' +
          'Paste a token from the Supabase account that holds it.';
      } else if (update) {
        note.textContent = 'Updating your family’s server (' + PV.ref + ')' +
          (PV.fromVersion ? ' from version ' + PV.fromVersion : '') +
          ' to version ' + PV.engine.SCHEMA_VERSION + '. It adds what’s new and changes nothing ' +
          'your family has saved. Paste a token from the Supabase account that holds it.';
      } else if (resuming) {
        note.textContent = 'Finishing the server you started' +
          (PV.startedAt ? ' on ' + new Date(PV.startedAt).toLocaleString() : '') +
          ' (' + PV.ref + '). Paste a token from the same Supabase account.';
      }
    }
    if (over) over.style.display = resuming ? 'block' : 'none';
  }

  function pvSetTitle(title, sub) {
    const t = $('pv-title');
    if (t) t.textContent = title;
    const s = $('pv-subtitle');
    if (s) s.textContent = sub;
  }

  // Settings → Family server → Update, and the "needs updating" screen.
  // Anyone holding a token for the family's Supabase account may run it:
  // that account, not a role in the app, is the real authority over the
  // server, and the outdated screen comes before sign-in anyway.
  // What every run against the CURRENT family server needs: the app (native
  // HTTP), a supabase.co project to address, and the engine.
  async function pvServerPrereqs(say, doing) {
    if (!isNative() || !window.Capacitor?.Plugins?.CapacitorHttp) {
      say(doing + ' needs the Roamkeep Android app.');
      return null;
    }
    const ref = currentProjectRef();
    if (!ref) {
      say('This family server isn’t a supabase.co project, so the app can’t do this. See the owner guide.');
      return null;
    }
    try {
      return { ref, engine: await loadProvisionEngine() };
    } catch (e) {
      say(doing + ' isn’t available in this build (' + e.message + ').');
      return null;
    }
  }

  // An owner who forgot their password: reset codes never serve an owner
  // (a code goes to whoever issues it), so the authority is the Supabase
  // account that holds the server — its token, the same rules as setup.
  // The new password is chosen BEFORE the token, on the sign-in screen, and
  // held in PV only until it has been used to sign in.
  async function pvStartRecover() {
    const email = ($('rs-e')?.value || '').trim();
    const password = $('rs-p')?.value || '';
    if (!email) { setErr('auth-err', 'Enter your email first.'); return; }
    const weak = await passwordProblem(password, email);
    if (weak) { setErr('auth-err', weak); return; }
    const pre = await pvServerPrereqs((m) => setErr('auth-err', m), 'Resetting an owner’s password');
    if (!pre) return;
    $('rs-p').value = '';
    PV = {
      mode: 'recover', engine: pre.engine, api: null, running: false, ref: pre.ref, returnTo: 's-auth',
      email, password, panel: null, history: []
    };
    pvBindLifecycle();
    pvSetTitle('Reset your password', 'With the Supabase account that holds your server');
    show('s-provision');
    pvPanel('token', { root: true });
    setErr('pv-token-err', '');
  }

  async function pvStartUpdate() {
    const pre = await pvServerPrereqs((m) => toast(m, 'err'), 'Updating your family server');
    if (!pre) return;
    const { ref, engine } = pre;
    const returnTo = (document.querySelector('.screen.on') || {}).id || 's-app';
    closeSettings();
    // Already current (or unreadable): the same run, offered as a repair.
    const repair = !(S.schemaVersion != null && S.schemaVersion < engine.SCHEMA_VERSION);
    PV = {
      mode: 'update', repair, engine, api: null, running: false, ref, returnTo,
      fromVersion: S.schemaVersion, handedOver: false, panel: null, history: []
    };
    pvBindLifecycle();
    if (repair) pvSetTitle('Check and repair your family’s server', 'Re-installs what keeps it working');
    else pvSetTitle('Update your family’s server', 'Brings it up to date with this app');
    show('s-provision');
    pvPanel('token', { root: true });
    setErr('pv-token-err', '');
  }

  async function pvStart() {
    setConnectErr('');
    if (!isNative() || !window.Capacitor?.Plugins?.CapacitorHttp) {
      setConnectErr('Setting up a new family needs the Roamkeep Android app.');
      return;
    }
    let engine;
    try {
      engine = await loadProvisionEngine();
    } catch (e) {
      setConnectErr('Setup isn’t available in this build (' + e.message + ').');
      return;
    }
    // The terms come before anything is created on anyone's behalf.
    if ((await loadTermsAccepted()) < TERMS_VERSION) await askTerms();
    const saved = await loadProvisionState();
    PV = {
      mode: 'setup', engine, api: null, running: false, orgs: [], orgId: null, region: null,
      ref: saved ? saved.ref : null, startedAt: saved ? saved.at : null,
      cfg: null, panel: null, history: []
    };
    pvBindLifecycle();
    pvSetTitle('Set up your family', 'Your family’s own server, in about five minutes');
    show('s-provision');
    pvPanel(PV.ref ? 'token' : 'intro', { root: true });
    setErr('pv-token-err', '');
  }

  async function pvCancel() {
    if (PV && PV.running) return;
    const back = PV && (PV.mode === 'update' || PV.mode === 'recover') ? PV.returnTo : null;
    PV = null;
    const inp = $('pv-token-inp');
    if (inp) inp.value = '';
    if (back) { show(back); return; }
    await refreshProvisionResume();
    show('s-connect');
  }

  async function pvStartOver() {
    if (!PV || PV.running) return;
    if (!confirm('Start a new server instead?\n\nThe one you started earlier (' + PV.ref +
      ') stays in your Supabase account. Delete it there if you don’t need it, since a free account allows two.')) return;
    await clearProvisionState();
    PV.ref = null;
    PV.startedAt = null;
    pvRenderTokenPanel();
    setErr('pv-token-err', '');
  }

  async function pvTokenGo() {
    if (!PV) return;
    const inp = $('pv-token-inp');
    const token = ((inp && inp.value) || '').trim();
    if (inp) inp.value = '';
    setErr('pv-token-err', '');
    if (token.length < 20 || /\s/.test(token)) {
      setErr('pv-token-err', 'That doesn’t look like an access token. Copy the whole token from Supabase and paste it again.');
      return;
    }
    const btn = $('pv-token-go');
    if (btn) btn.disabled = true;
    try {
      const api = PV.engine.createClient({ token, http: pvHttp });
      if (PV.ref) {
        // Resuming or updating: check the token against that project alone,
        // which is also the token check. Never list organizations here: a
        // project-scoped token (Supabase's default since October 2026) may
        // not, and needs no more than the one project.
        //
        // A 404 means a token from a different account, far more often than
        // a deleted project, so say that and keep the ref. A 403 means the
        // right account but a token that doesn't reach this project.
        try {
          await api.getProject(PV.ref);
        } catch (e) {
          if (e instanceof PV.engine.ApiError && e.status === 404) {
            setErr('pv-token-err', PV.mode === 'update' || PV.mode === 'recover'
              ? 'This Supabase account doesn’t hold your family’s server (' + PV.ref +
                '). Paste a token from the account that does.'
              : 'This Supabase account doesn’t have the server you started (' + PV.ref +
                '). Paste a token from the account you used, or start a new server instead.');
            return;
          }
          if (e instanceof PV.engine.ApiError && e.status === 403) {
            setErr('pv-token-err', 'That token can’t reach your family’s server (' + PV.ref +
              '). Create one whose Resource access includes that project, or its organization, ' +
              'with Full access.');
            return;
          }
          throw e;
        }
        if (pvLeftDuringCheck()) return;
        PV.api = api;
        pvPanel('run');
        pvRun();
        return;
      }
      // A new server: creating a project needs an organization-wide token,
      // and listing organizations is both the token check and the picker.
      const orgs = await api.listOrganizations();
      if (pvLeftDuringCheck()) return;
      PV.api = api;
      PV.orgs = Array.isArray(orgs) ? orgs : [];
      pvPrepareWhere();
      pvPanel('where');
    } catch (e) {
      setErr('pv-token-err', pvErrorText(e, 'token'));
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  // The app went to the background while the token was being checked. The
  // check's answer arrives anyway, but the token must not be kept: nothing
  // is running yet that needs it, which is the rule for leaving the app
  // between steps. (4.11.1)
  function pvLeftDuringCheck() {
    if (!_pvBackground) return false;
    pvPanel('token', { root: true });
    setErr('pv-token-err', 'Roamkeep forgot the token when you left the app, to keep it safe. Paste it again to carry on.');
    return true;
  }

  function pvPrepareWhere() {
    const orgSel = $('pv-org');
    const orgField = $('pv-org-field');
    if (orgSel) {
      orgSel.innerHTML = '';
      PV.orgs.forEach((o) => {
        const opt = document.createElement('option');
        opt.value = o.id || o.slug || '';
        opt.textContent = o.name || o.id || '';
        orgSel.appendChild(opt);
      });
    }
    // One organization needs no question; none gets one made at Create.
    if (orgField) orgField.style.display = PV.orgs.length > 1 ? 'block' : 'none';

    const regSel = $('pv-region');
    if (regSel && !regSel.options.length) {
      PROVISION_REGIONS.forEach(([id, label]) => {
        const opt = document.createElement('option');
        opt.value = id;
        opt.textContent = label;
        regSel.appendChild(opt);
      });
      let tz = '';
      try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone; } catch (_) {}
      regSel.value = regionForTimeZone(tz);
    }
    setErr('pv-where-err', '');
  }

  function pvCreate() {
    if (!PV || PV.running) return;
    if (!PV.api) { pvPanel('token', { root: true }); return; }
    const org = $('pv-org');
    PV.orgId = (org && org.value) || (PV.orgs[0] && (PV.orgs[0].id || PV.orgs[0].slug)) || null;
    PV.region = ($('pv-region') && $('pv-region').value) || 'us-east-1';
    pvPanel('run');
    pvRun();
  }

  function pvRenderSteps(list, resuming) {
    const ol = $('pv-steps');
    if (!ol) return;
    ol.innerHTML = '';
    list.forEach((s) => {
      const li = document.createElement('li');
      li.id = 'pv-st-' + s.id;
      if (resuming && s.id === 'create') li.className = 'done';
      const ic = document.createElement('span');
      ic.className = 'pv-ic';
      const txt = document.createElement('span');
      txt.textContent = s.label;
      const sub = document.createElement('span');
      sub.className = 'pv-sub';
      sub.textContent = s.sub || '';
      txt.appendChild(sub);
      li.appendChild(ic);
      li.appendChild(txt);
      ol.appendChild(li);
    });
  }

  function pvStep(id, state, sub) {
    const li = $('pv-st-' + id);
    if (!li) return;
    li.className = state || '';
    if (sub !== undefined) {
      const s = li.querySelector('.pv-sub');
      if (s) s.textContent = sub;
    }
  }

  function pvStatusText(status, secs) {
    const words = { COMING_UP: 'Starting up', CREATING: 'Being created', RESTORING: 'Restoring' };
    const w = words[status] || String(status || '').toLowerCase().replace(/_/g, ' ');
    return w + ' · ' + secs + 's';
  }

  // The app's own first contact, done here so a slow schema-cache reload
  // fails at a step that says so, not as an "outdated server" screen on a
  // server made seconds ago.
  async function pvWaitForApi(cfg, want) {
    let last = '';
    for (let i = 0; i < 12; i++) {
      try {
        const r = await fetch(cfg.url + '/rest/v1/rpc/roamkeep_schema_version', {
          method: 'POST',
          headers: { apikey: cfg.anonKey, 'Content-Type': 'application/json' },
          body: '{}'
        });
        if (r.ok) {
          const d = await r.json();
          const row = Array.isArray(d) ? d[0] : d;
          if (row && Number(row.schema_version) >= want) return;
          last = 'version ' + (row && row.schema_version);
        } else {
          last = 'HTTP ' + r.status;
        }
      } catch (e) {
        last = (e && e.message) || 'unreachable';
      }
      await pvSleep(5000);
    }
    throw new Error('the new server isn’t answering this phone yet (' + last + ')');
  }

  // One run, setup or update. PV.stage is the engine step (for the error
  // text), PV.current the visible row (for the red mark).
  async function pvRun() {
    if (!PV || PV.running) return;
    if (!PV.api) { pvPanel('token', { root: true }); return; }
    const mode = PV.mode;
    const update = mode === 'update';
    const E = PV.engine;
    const api = PV.api;
    PV.running = true;
    PV.stage = PV.current = mode === 'setup' ? 'create' : 'find';
    pvKeepAwake(true);
    pvRenderSteps(mode === 'recover' ? PV_RECOVER_STEPS
      : !update ? PV_STEPS : PV.repair ? PV_REPAIR_STEPS : PV_UPDATE_STEPS, mode === 'setup' && !!PV.ref);
    setErr('pv-run-err', '');
    const retry = $('pv-retry');
    const later = $('pv-run-later');
    if (retry) retry.style.display = 'none';
    if (later) later.style.display = 'none';
    try {
      if (mode === 'recover') await pvRunRecover(E, api);
      else if (update) await pvRunUpdate(E, api);
      else await pvRunSetup(E, api);
    } catch (e) {
      console.warn('phone ' + mode + ' stopped at', PV.stage,
        (e && e.status) || '', (e && e.message) || e);
      pvStep(PV.current, 'fail');
      setErr('pv-run-err', pvErrorText(e, PV.stage));
      if (retry) retry.style.display = e && e.pvReason ? 'none' : 'block';
      if (later) {
        // A 403 is a token without enough access: the way on is a new one,
        // so the way back is offered even before a project exists.
        later.textContent = pvLaterLabel();
        later.style.display = mode !== 'setup' || PV.ref || (e && e.status === 403) ? 'block' : 'none';
      }
    } finally {
      PV.running = false;
      pvKeepAwake(false);
      // 4.11.1: a run keeps the token while the app is in the background,
      // but only until it ends. One that failed out there used to leave it
      // in place for as long as the app stayed open.
      if (_pvBackground) PV.api = null;
    }
  }

  // The engine's steps, each lit on the visible row it belongs to.
  async function pvRunEngineSteps(api, steps, rows) {
    const out = {};
    for (const s of steps) {
      const row = rows.find((u) => u.engine && u.engine.includes(s.id));
      PV.stage = s.id;
      if (row) { PV.current = row.id; pvStep(row.id, 'run'); }
      out[s.id] = await s.run(api, PV.ref);
      if (row && row.engine[row.engine.length - 1] === s.id) pvStep(row.id, 'done');
    }
    return out;
  }

  async function pvRunRecover(E, api) {
    pvStep('find', 'run');
    // A Roamkeep server at all (any version: the password write needs
    // nothing from v17). A newer schema is no obstacle here.
    const can = await E.checkUpgradeable(api, PV.ref);
    if (!can.ok && can.reason === 'not-roamkeep') {
      const err = new Error('cannot recover: not-roamkeep');
      err.pvReason = 'not-roamkeep';
      throw err;
    }
    pvStep('find', 'done');
    PV.stage = PV.current = 'reset';
    pvStep('reset', 'run');
    const n = await E.setUserPassword(api, PV.ref, PV.email, PV.password);
    if (!n) {
      const err = new Error('no account with that email');
      err.pvReason = 'no-account';
      throw err;
    }
    pvStep('reset', 'done');
    PV.api = null;   // finished with the token
    const who = $('pv-recovered-who');
    if (who) who.textContent = 'For ' + PV.email + '. Sign in with it now.';
    pvPanel('recovered', { root: true });
  }

  // The new password, used once to sign in and then dropped with PV.
  async function pvRecoverSignIn() {
    const email = PV && PV.email;
    const password = PV && PV.password;
    PV = null;
    show('s-auth');
    authTab('in');
    if (!email || !password) return;
    $('si-e').value = email;
    const { error } = await S.sb.auth.signInWithPassword({ email, password });
    if (error) setErr('auth-err', error.message);
  }

  async function pvRunUpdate(E, api) {
    pvStep('find', 'run');
    const can = await E.checkUpgradeable(api, PV.ref);
    if (!can.ok) {
      const err = new Error('cannot update: ' + can.reason);
      err.pvReason = can.reason;
      err.version = can.version;
      throw err;
    }
    PV.fromVersion = can.version;
    const from = can.version === null ? 'untracked' : can.version;
    pvStep('find', 'done', can.version === E.SCHEMA_VERSION
      ? 'Version ' + from + ' (current)'
      : 'Version ' + from + ' → ' + E.SCHEMA_VERSION);

    const out = await pvRunEngineSteps(api,
      E.upgradeSteps({ schemaSql: E.schemaSql, functions: E.functions }),
      PV.repair ? PV_REPAIR_STEPS : PV_UPDATE_STEPS);
    PV.handedOver = out.signups === 'handed-over';

    PV.stage = PV.current = 'check';
    pvStep('check', 'run');
    await pvWaitForApi({ url: SB_URL, anonKey: SB_KEY }, E.SCHEMA_VERSION);
    pvStep('check', 'done');

    PV.api = null;   // finished with the token
    // What the run found, not what the app assumed when it started: a repair
    // can turn out to have been an update (another phone was behind), and
    // the other way round.
    const updated = PV.fromVersion !== E.SCHEMA_VERSION;
    const head = $('pv-updated-head');
    if (head) {
      head.textContent = updated ? '✅ Your family’s server is up to date'
        : '✅ Your family’s server has been checked and repaired';
    }
    const ver = $('pv-updated-ver');
    if (ver) {
      ver.textContent = updated
        ? 'Version ' + (PV.fromVersion === null ? 'untracked' : PV.fromVersion) + ' → ' + E.SCHEMA_VERSION + '.'
        : 'Version ' + E.SCHEMA_VERSION + ': database functions and notifications re-installed.';
    }
    const stuck = $('pv-updated-stuck');
    if (stuck) stuck.style.display = updated ? '' : 'none';
    const handed = $('pv-handed');
    if (handed) handed.style.display = PV.handedOver ? 'block' : 'none';
    pvPanel('updated', { root: true });
  }

  async function pvRunSetup(E, api) {
    if (!PV.ref) {
      pvStep('create', 'run');
      let orgId = PV.orgId;
      if (!orgId) {
        const org = await api.createOrganization('Roamkeep');
        orgId = org && (org.id || org.slug);
        if (!orgId) throw new Error('Supabase made no organization');
        PV.orgId = orgId;
      }
      const created = await api.createProject({
        name: 'roamkeep', organization_id: orgId, region: PV.region, db_pass: pvDbPassword()
      });
      const ref = created && (created.id || created.ref);
      if (!ref || !/^[a-z0-9]+$/.test(ref)) throw new Error('Supabase returned no project reference');
      // Stored before anything else can fail, so a killed app can resume
      // rather than leave a project nobody knows about.
      PV.ref = ref;
      PV.startedAt = new Date().toISOString();
      await saveProvisionState({ ref, at: PV.startedAt });
    }
    pvStep('create', 'done');

    PV.stage = PV.current = 'start';
    pvStep('start', 'run');
    await E.waitForProject(api, PV.ref, {
      onTick: (status, secs) => pvStep('start', 'run', pvStatusText(status, secs))
    });
    pvStep('start', 'done', '');

    const out = await pvRunEngineSteps(api,
      E.setupSteps({ schemaSql: E.schemaSql, functions: E.functions }), PV_STEPS);
    if (!out.key) throw new Error('no client key');
    const cfg = { url: 'https://' + PV.ref + '.supabase.co', anonKey: out.key };

    PV.stage = PV.current = 'check';
    pvStep('check', 'run');
    await pvWaitForApi(cfg, E.SCHEMA_VERSION);
    pvStep('check', 'done');

    // Finished with the token: drop it before anything else happens.
    PV.api = null;
    PV.cfg = { ...cfg, fresh: true };
    await saveBackendConfig(PV.cfg);
    await clearProvisionState();
    pvPanel('done', { root: true });
  }

  // The server is built but the app was closed before its owner had an
  // account: killed, or Android's Back, which leaves the app from any
  // screen. Reopen on the panel it was showing. Its Create my account button
  // carries on as before, and the token reminder is not lost.
  function pvReopenReady(cfg) {
    const ref = (/^https:\/\/([a-z0-9]+)\.supabase\.co$/.exec(cfg.url) || [])[1] || null;
    PV = {
      mode: 'setup', engine: null, api: null, running: false, orgs: [], orgId: null, region: null,
      ref, startedAt: null, cfg, panel: null, history: []
    };
    pvSetTitle('Set up your family', 'Your family’s own server, in about five minutes');
    show('s-provision');
    pvPanel('done', { root: true });
  }

  function pvRetry() {
    if (!PV || PV.running) return;
    if (!PV.api) { pvPanel('token', { root: true }); return; }
    pvRun();
  }

  async function pvFinish() {
    const cfg = PV && PV.cfg;
    PV = null;
    if (!cfg) { show('s-connect'); return; }
    await startWithBackend(cfg);
  }

  // Forget the family server entirely: sign out, tear down native
  // tracking, drop the stored config, and return to the Connect screen.
  // The counterpart to applySetupConfig — needed both for switching
  // servers and for handing a device on.
  /**
   * Who is offered the Leave button, and what the others are told instead.
   *
   * The server is the authority — leave_keep() raises child_cannot_leave and
   * last_owner regardless of what the UI does. This only avoids offering
   * somebody a button that is certain to fail. Re-evaluated on every open,
   * because roles and member_type both change while the app is running.
   */
  // 4.11.1 (schema v18, "leaving deletes you"): one way out. On a server with
  // v17's account features, leaving a family and deleting your account are
  // the same act: delete_my_account takes the sign-in with everything else,
  // and from v18 leave_keep, an owner's Remove and a completed child request
  // do too. So the separate "Leave this Keep" button goes, and "Delete my
  // account" says what it is. A server older than v17 has no account
  // deletion, and keeps "Leave this Keep".
  function leaveDeletes() { return S.schemaVersion >= SCHEMA_WITH_V17_ACCOUNTS; }
  function leaveLabel() { return leaveDeletes() ? 'Leave and delete my account' : 'Leave this Keep'; }

  function renderLeaveKeep() {
    const btn = $('leave-keep-btn');
    const note = $('leave-keep-note');
    if (!btn || !note) return;
    const delBtn = $('delete-account-btn');
    if (delBtn) delBtn.textContent = leaveDeletes() ? 'Leave and delete my account' : 'Delete my account';

    const me = myMember();
    if (!me || leaveDeletes()) { btn.style.display = 'none'; note.style.display = 'none'; return; }

    const isChild = me.member_type === 'child';
    const owners = S.members.filter(m => m.role === 'owner').length;
    const lastOwner = me.role === 'owner' && owners <= 1;

    btn.style.display = (isChild || lastOwner) ? 'none' : 'block';

    if (isChild) {
      note.textContent = 'Ask an adult in your family if you want to leave this Keep.';
    } else if (lastOwner) {
      note.textContent = 'You are the only owner, so you cannot leave. The rest of '
        + 'the family would be left with nobody able to manage the Keep. Make someone '
        + 'else an owner first, or delete the Supabase project to remove everything.';
    }
    note.style.display = (isChild || lastOwner) ? 'block' : 'none';
  }

  /**
   * Leave the Keep: delete this member and everywhere they have been.
   *
   * landing/privacy has always promised this. Until 4.8.3 nothing in the app
   * could do it — signing out only set online=false, and the membership,
   * the location history and the check-ins all survived it.
   *
   * Deliberately does NOT sign out or clear the backend config: after the
   * reload the session is still good, no member row is found, and the user
   * lands on the create-or-join screen. Leaving a family is not the same
   * decision as handing the phone on.
   */
  async function leaveKeep() {
    const me = myMember();
    if (!me) return;
    if (!confirm(
      'Leave ' + (S.keepName || 'this Keep') + '?\n\n'
      + 'Your membership, your location history and your check-ins will be '
      + 'permanently deleted from your family’s server. Your family will no '
      + 'longer see where you are.\n\n'
      + 'This cannot be undone.'
    )) return;

    const btn = $('leave-keep-btn');
    if (btn) { btn.disabled = true; btn.textContent = '⏳ Leaving…'; }

    _leaving = true;
    const { error } = await S.sb.rpc('leave_keep', { p_member_id: me.id });
    if (error) {
      _leaving = false;
      if (btn) { btn.disabled = false; btn.textContent = 'Leave this Keep'; }
      toast(mapRpcError(error), 'err');
      return;
    }
    unsubscribeTrail();

    // Stop the OS firing transitions into a keep this device is no longer
    // part of. clearAll wipes the stored auth, places and pending queue —
    // exactly right here, where the membership those referred to is gone.
    const NG = nativeGeo();
    if (NG) {
      try { await NG.clearAll(); } catch (_) {}
      try { await NG.stopLocationUpdates(); } catch (_) {}
    }
    S._nativeGeoReady = false;
    S._nativeLocReady = false;
    if (S.channel) { try { S.sb.removeChannel(S.channel); } catch (_) {} S.channel = null; }

    // Full reload for the same reason as disconnectBackend: it resets every
    // module-level cache honestly instead of hand-clearing each one.
    location.reload();
  }

  // ── DELETE MY ACCOUNT (v17) ────────────────────────────────────
  // The sign-in itself, not only the membership: Play requires it of an app
  // that creates accounts, and the person is owed it regardless. The server
  // (delete_my_account) decides; the sheet only explains what will happen
  // and refuses up front what the server would refuse: the last owner of a
  // Keep others are still in.
  //
  // A child can't delete their own account, as they can't leave. The same
  // sheet lets them ask the owners instead (request_account_deletion), and
  // an owner deletes it from the Family tab (delete_child_account). That
  // request is the child's in-app path to deletion, which Play requires.
  function openDeleteAccount() {
    const me = myMember();
    const keep = S.keepName || 'your Keep';
    const owners = S.members.filter((m) => m.role === 'owner').length;
    const others = S.members.filter((m) => m.id !== S.myId).length;
    const child = !!me && me.member_type === 'child';
    let text;
    let can = true;
    let ask = false;
    if (!(S.schemaVersion >= SCHEMA_WITH_V17_ACCOUNTS)) {
      can = false;
      text = 'Deleting your account needs your family’s server to be updated first' + (amOwner()
        ? ' (Settings → Family server).'
        : child
        ? '. Until then, ask an owner to remove you from the Keep and delete your sign-in in Supabase (Authentication → Users).'
        : '. Until then you can leave the Keep, and an owner can remove your sign-in in Supabase (Authentication → Users).');
    } else if (child) {
      can = false;
      ask = true;
      text = me.deletion_requested_at
        ? 'You asked for your account to be deleted on ' + signupsWhen(new Date(me.deletion_requested_at)) +
          ', and the owners of ' + keep + ' have been told. When one of them deletes it, this device ' +
          'signs out. Changed your mind? Cancel your request.'
        : 'Children can’t delete their own account. You can ask the owners of ' + keep + ' to delete it. ' +
          'They get a message, and when one of them does, your account, your location history and your ' +
          'check-ins are deleted and this device signs out. Meanwhile you can always disconnect this ' +
          'device in Settings.';
    } else if (me && me.role === 'owner' && owners <= 1 && others > 0) {
      can = false;
      text = 'You’re the only owner of ' + keep + ', and others are still in it. Make someone else an ' +
        'owner first (Family tab), then come back.';
    } else if (others === 0) {
      text = 'This deletes your account on this family server and, because nobody else is in it, ' +
        keep + ' with all its places and history. It can’t be undone.';
    } else {
      text = 'Leaving ' + keep + ' deletes your account on this family server: your membership, your ' +
        'location history, your check-ins and your sign-in. Places you added stay with the family, and ' +
        'your family will see you leave. To come back later you would need a new invite. It can’t be undone.';
    }
    const title = $('del-title');
    if (title) title.textContent = leaveLabel();
    const go = $('del-go');
    if (go) go.textContent = leaveLabel();
    const body = $('del-body');
    if (body) body.textContent = text;
    const form = $('del-form');
    if (form) form.style.display = can ? '' : 'none';
    const askBox = $('del-child');
    if (askBox) askBox.style.display = ask ? '' : 'none';
    const askBtn = $('del-ask');
    if (askBtn) askBtn.textContent = me && me.deletion_requested_at ? 'Cancel my request' : 'Ask to leave and delete my account';
    setErr('del-child-err', '');
    const inp = $('del-confirm');
    if (inp) inp.value = '';
    setErr('del-err', '');
    closeSettings();
    const sheet = $('del-sheet');
    const scrim = $('del-scrim');
    showSheet(sheet);
    if (scrim) scrim.classList.add('on');
    document.body.classList.add('sheet-open');
  }

  // A child asks the owners to delete their account, or takes it back.
  async function deleteAsk() {
    const me = myMember();
    if (!me) return;
    const on = !me.deletion_requested_at;
    const btn = $('del-ask');
    if (btn) btn.disabled = true;
    const { error } = await S.sb.rpc('request_account_deletion', { p_on: on });
    if (btn) btn.disabled = false;
    if (error) { setErr('del-child-err', mapRpcError(error)); return; }
    me.deletion_requested_at = on ? new Date().toISOString() : null;
    toast(on ? 'The owners have been asked to delete your account' : 'Request cancelled', 'ok');
    openDeleteAccount();   // the sheet in its new state
  }

  function closeDeleteAccount() {
    const sheet = $('del-sheet');
    const scrim = $('del-scrim');
    if (sheet) sheet.classList.remove('open', 'half', 'full');
    if (scrim) scrim.classList.remove('on');
    document.body.classList.remove('sheet-open');
  }

  async function deleteAccountGo() {
    if (($('del-confirm')?.value || '').trim().toUpperCase() !== 'DELETE') {
      setErr('del-err', 'Type DELETE to confirm.');
      return;
    }
    const btn = $('del-go');
    if (btn) { btn.disabled = true; btn.textContent = '⏳ Deleting…'; }
    // The member row goes with the account, and the realtime DELETE for it
    // must not be mistaken for an owner removing us (see leaveKeep).
    _leaving = true;
    const { error } = await S.sb.rpc('delete_my_account');
    if (error) {
      _leaving = false;
      if (btn) { btn.disabled = false; btn.textContent = leaveLabel(); }
      setErr('del-err', mapRpcError(error));
      return;
    }
    // The account is gone: nothing on this device may go on acting for it.
    unsubscribeTrail();
    const NG = nativeGeo();
    if (NG) {
      try { await NG.clearAll(); } catch (_) {}
      try { await NG.stopLocationUpdates(); } catch (_) {}
    }
    S._nativeGeoReady = false;
    S._nativeLocReady = false;
    if (S.channel) { try { S.sb.removeChannel(S.channel); } catch (_) {} S.channel = null; }
    await signOutHere();
    // No account here any more, so no reason to stay pointed at this server:
    // back to Connect, as after Disconnect.
    await clearBackendConfig();
    location.reload();
  }

  // ── NEW ACCOUNTS (v17) ─────────────────────────────────────────
  // Sign-up is project-wide, so set_signups() lets only an owner of the
  // project's first family change it. Three states, one tap each way:
  // open (the pre-v17 default), closed, and closed-but-open-until — the
  // window phone setup leaves, which closes itself if nobody remembers to.
  async function loadSignups() {
    if (!(S.schemaVersion >= SCHEMA_WITH_V17_ACCOUNTS)) return null;
    const { data, error } = await S.sb.from('roamkeep_meta')
      .select('signups_closed, signups_open_until').maybeSingle();
    if (error || !data) return null;
    const until = data.signups_open_until ? new Date(data.signups_open_until) : null;
    const state = !data.signups_closed ? 'open'
      : (until && until.getTime() > Date.now()) ? 'window' : 'closed';
    return { state, until };
  }

  const signupsWhen = (d) => d.toLocaleString(undefined,
    { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

  async function renderSignupsSetting() {
    const block = $('signups-block');
    if (!block) return;
    if (!amOwner()) { block.style.display = 'none'; return; }
    block.style.display = 'block';
    const st = $('signups-state');
    const acts = $('signups-actions');
    if (acts) clear(acts);
    if (!(S.schemaVersion >= SCHEMA_WITH_V17_ACCOUNTS)) {
      if (st) st.textContent = 'Opening and closing new accounts from here needs your family server ' +
        'updated (Family server, below).';
      return;
    }
    if (st) st.textContent = 'Checking…';
    const s = await loadSignups();
    if (!s) { if (st) st.textContent = 'Couldn’t read this setting. Check your connection.'; return; }
    const action = (mode, label) => el('button', { class: 'btn', dataset: { action: 'signups-set', mode }, text: label });
    if (s.state === 'open') {
      st.textContent = 'Open: anyone with your setup link can create an account.';
      acts.appendChild(action('close', 'Close'));
    } else if (s.state === 'window') {
      st.textContent = 'Open until ' + signupsWhen(s.until) + ', then closed automatically.';
      acts.appendChild(action('close', 'Close now'));
    } else {
      st.textContent = 'Closed: nobody new can create an account.';
      acts.appendChild(action('open3', 'Open for 3 days'));
    }
  }

  /** @returns true if the server took it */
  async function applySignups(mode) {
    const args = mode === 'open3'
      ? { p_closed: true, p_open_until: new Date(Date.now() + 3 * 86400000).toISOString() }
      : { p_closed: true, p_open_until: null };
    const { error } = await S.sb.rpc('set_signups', args);
    if (error) {
      toast(/not_owner/.test(error.message || '')
        ? 'Only the owner of the first family on this server can change new accounts.'
        : mapRpcError(error), 'err');
      return false;
    }
    toast(mode === 'open3' ? 'New accounts open for 3 days' : 'New accounts closed', 'ok');
    return true;
  }

  async function setSignups(t) {
    t.disabled = true;
    await applySignups(t.dataset.mode);
    renderSignupsSetting();
  }

  /**
   * The Invite sheet's line about sign-ups — an invite to a closed door is
   * the commonest way for one to fail — and the question Share asks.
   */
  async function renderInviteSignups() {
    const line = $('inv-signups');
    if (!line) return null;
    const s = await loadSignups();
    S._inviteSignups = s;
    line.textContent = !s ? ''
      : s.state === 'closed' ? '⚠️ New accounts are closed, so someone new can’t sign up yet. You’ll be asked when you share.'
      : s.state === 'window' ? 'New accounts are open until ' + signupsWhen(s.until) + '.'
      : '';
    line.style.display = line.textContent ? 'block' : 'none';
    return s;
  }

  // ── JOIN APPROVAL (v17) ────────────────────────────────────────
  // A Keep with require_approval on admits a joiner as PENDING: in
  // keep_members, but private_user_keep_ids() leaves them out of every
  // policy, their own row included. So the joiner learns where they stand
  // only through my_membership(), and nothing on their phone starts (no
  // tracking, no geofences, no push token) until an owner lets them in. It
  // couldn't: every write would be refused, and enough refusals stop the
  // native side for good (RLS_REJECTIONS_TO_STOP).
  //
  // No push reaches a pending phone either: its token can't be saved until
  // it is a member. So the waiting screen polls while it is open, and a
  // closed app finds out when it is next opened.
  const PENDING_KEY = 'rk_pending_join';
  const PENDING_POLL_MS = 15000;
  let _pendingTimer = null;
  let _pendingBusy = false;
  let _pendingVisBound = false;

  /**
   * Signed in, and the launch query found no membership. Before v17 that
   * only ever meant "not in a Keep". Now it may mean "waiting", and if this
   * phone was waiting last time and the membership has gone, an owner
   * declined it.
   */
  async function resolveNoMembership() {
    // An owner may have deleted this account: a child's (v17), anyone they
    // remove (v18), or a request they declined (v19). The session outlives
    // the account until its token expires, so ask the auth server.
    if (await accountGone()) {
      const declined = await wasPendingHere();
      await prefSet(PENDING_KEY, '');
      await teardownNative();
      await signOutHere();
      // SIGNED_OUT does this too, but not if signOut itself failed.
      S.authHandled = false;
      S.user = null;
      show('s-auth');
      if (declined) {
        authTab('up');
        setErr('auth-err', declinedText(declined));
      } else {
        toast('Your account on this family server was deleted.', 'err');
      }
      return;
    }
    if (S.schemaVersion >= SCHEMA_WITH_V17_ACCOUNTS) {
      const { data, error } = await S.sb.rpc('my_membership');
      const row = Array.isArray(data) ? data[0] : data;
      if (!error && row) {
        if (row.approved) { await enterApproved(row); return; }
        await showPending(row);
        return;
      }
      // A failed check falls through to the join screen. If they are in
      // fact waiting, joining again answers 'pending' and brings them back.
      if (!error && (await wasPendingHere())) { await pendingDeclined(); return; }
    }
    showKeepScreen();
  }

  // The keep name this account was last seen waiting for, if it was this
  // account. Kept per user, so a different sign-in is never told about it.
  async function wasPendingHere() {
    try {
      const v = JSON.parse((await prefGet(PENDING_KEY)) || 'null');
      return v && S.user && v.u === S.user.id ? (v.k || 'the Keep') : null;
    } catch (_) { return null; }
  }

  async function showPending(row) {
    S.pendingMemberId = row.member_id || null;
    S.pendingKeepName = row.keep_name || '';
    await prefSet(PENDING_KEY, JSON.stringify({ u: S.user ? S.user.id : null, k: S.pendingKeepName }));
    const k = $('pend-keep');
    if (k) k.textContent = S.pendingKeepName ? 'You asked to join ' + S.pendingKeepName + '.' : 'You asked to join a Keep.';
    setErr('pend-err', '');
    show('s-pending');
    stopPendingPoll();
    _pendingTimer = setInterval(() => {
      if (document.visibilityState === 'visible') pendingPoll(false);
    }, PENDING_POLL_MS);
    if (!_pendingVisBound) {
      _pendingVisBound = true;
      // Coming back to the app is the likeliest moment it changed.
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible' && _pendingTimer) pendingPoll(false);
      });
    }
  }

  function stopPendingPoll() {
    if (_pendingTimer) { clearInterval(_pendingTimer); _pendingTimer = null; }
  }

  async function pendingPoll(manual) {
    if (_pendingBusy || !S.sb) return;
    _pendingBusy = true;
    const btn = $('pend-check');
    if (manual && btn) { btn.disabled = true; btn.textContent = '⏳ Checking…'; }
    try {
      const { data, error } = await S.sb.rpc('my_membership');
      if (error) {
        if (manual) setErr('pend-err', 'Couldn’t reach your family server. Try again in a moment.');
        return;
      }
      setErr('pend-err', '');
      const row = Array.isArray(data) ? data[0] : data;
      if (!row) { await pendingDeclined(); return; }
      if (row.approved) { await enterApproved(row); return; }
      if (manual) toast('Still waiting for an owner', 'ok');
    } finally {
      _pendingBusy = false;
      if (manual && btn) { btn.disabled = false; btn.textContent = 'Check now'; }
    }
  }

  // Let in. From here it is an ordinary launch, exactly as after a join.
  async function enterApproved(row) {
    stopPendingPoll();
    await prefSet(PENDING_KEY, '');
    S.keepId = row.keep_id;
    S.keepCode = '';
    S.keepName = row.keep_name;
    S.myId = row.member_id;
    await launchApp();
    toast('🏰 You’re in. Welcome to ' + row.keep_name + '!', 'ok');
  }

  async function pendingDeclined() {
    stopPendingPoll();
    const name = (await wasPendingHere()) || S.pendingKeepName || 'the Keep';
    await prefSet(PENDING_KEY, '');
    // v19: declining deletes the account made to ask, so this session is all
    // that is left of it. Going back to the Keep screen on it was the 4.11.1
    // cancel bug again: joining from there fails on a foreign key. Decided by
    // the auth server's answer rather than the schema version, so an older
    // server, where a declined account survives, keeps the old behaviour.
    if (await accountGone()) {
      await signOutHere();
      S.authHandled = false;
      S.user = null;
      show('s-auth');
      authTab('up');
      setErr('auth-err', declinedText(name));
      return;
    }
    showKeepScreen();
    keepTab('jo');
    setErr('keep-err', 'Your request to join ' + name + ' wasn’t accepted. If you think that’s a mistake, ask them for a new invite.');
  }

  function declinedText(name) {
    return 'Your request to join ' + name + ' wasn’t accepted, and the account you made to ask '
      + 'was deleted. If you think that’s a mistake, ask them for a new invite.';
  }

  // True only when the auth server says this session's account no longer
  // exists. Anything else, a network failure included, is false: a check
  // that can't reach the server must never sign anyone out.
  async function accountGone() {
    try {
      const { error } = await S.sb.auth.getUser();
      return !!error && (error.code === 'user_not_found' || /does not exist/i.test(error.message || ''));
    } catch (_) { return false; }
  }

  // 4.11.2: from v18, leave_keep deletes the leaver's sign-in, and a pending
  // member's cancel goes through it, so cancelling a request deletes the
  // account made to send it. Nothing said so, and the app went back to the
  // Keep screen on an account that no longer existed: joining again then
  // failed with a raw foreign-key error (keep_join_attempts_user_id_fkey).
  // An owner's Decline keeps the account; this does not, so the
  // question says so, and the phone signs out after it. A pending member
  // has nothing native running (no service, fences or push token), so there
  // is nothing else to tear down.
  async function cancelPending() {
    const name = S.pendingKeepName || 'this Keep';
    const deletes = S.schemaVersion >= SCHEMA_WITH_LEAVE_DELETES;
    if (!confirm('Cancel your request to join ' + name + '?' + (deletes
      ? '\n\nThis also deletes the account you made to join. To ask again later, '
        + 'you’ll need to create a new one.'
      : ''))) return;
    let id = S.pendingMemberId;
    if (!id) {
      const { data } = await S.sb.rpc('my_membership');
      const row = Array.isArray(data) ? data[0] : data;
      id = row && !row.approved ? row.member_id : null;
    }
    let gone = false;
    if (id) {
      const { error } = await S.sb.rpc('leave_keep', { p_member_id: id });
      if (error && !/member_not_found/.test(error.message || '')) {
        setErr('pend-err', mapRpcError(error));
        return;
      }
      // member_not_found: an owner got there first (declined, which keeps
      // the account), so the account is still there to use.
      gone = deletes && !error;
    }
    stopPendingPoll();
    await prefSet(PENDING_KEY, '');
    S.pendingMemberId = null;
    if (gone) {
      // As after Sign out: signOutHere empties the stored session even when
      // the server can't be reached, and without a SIGNED_OUT event a reload
      // is what starts clean. The server and the invite stay, so the person
      // can make a new account and ask again.
      if (!(await signOutHere())) { location.reload(); return; }
      show('s-auth');
      authTab('up');
      toast('Request cancelled, and your account deleted', 'ok');
      return;
    }
    showKeepScreen();
    toast('Request cancelled', 'ok');
  }

  // Owners: who is waiting, at the top of the Family tab, and a count on
  // the tab itself. Everyone else sees nothing of a join until it is
  // approved, and then it arrives as "joined".
  const _pendingAnnounced = new Set();

  function renderPending() {
    const owner = amOwner();
    const list = owner ? S.pending : [];
    // A child's request to have their account deleted (v17) waits on an
    // owner too, so it shares the section, the count and the toast.
    const asks = owner ? S.members.filter((m) => m.member_type === 'child' && m.deletion_requested_at) : [];
    const n = list.length + asks.length;
    document.querySelectorAll('.fam-badge').forEach((b) => {
      b.textContent = n ? String(n) : '';
      b.style.display = n ? '' : 'none';
    });
    // Once per person per session: at launch for a request made while the
    // app was shut, or as it arrives. A deletion request is keyed on its
    // time, so one asked again after being taken back is said again.
    for (const m of list) {
      if (_pendingAnnounced.has(m.id)) continue;
      _pendingAnnounced.add(m.id);
      toast('🙋 ' + (m.name || 'Someone') + ' wants to join', 'ok');
    }
    for (const m of asks) {
      const key = 'del:' + m.id + ':' + m.deletion_requested_at;
      if (_pendingAnnounced.has(key)) continue;
      _pendingAnnounced.add(key);
      toast('🗑 ' + (m.name || 'A child') + ' asked to delete their account', 'ok');
    }
    const host = $('pending-block');
    if (!host) return;
    clear(host);
    host.style.display = n ? '' : 'none';
    if (!n) return;
    if (asks.length) {
      host.appendChild(el('div', { class: 'sec-h', text: 'Asked to delete their account' }));
      host.appendChild(el('p', { class: 'note', text: 'Children can’t delete their own account, so they ask. '
        + 'Deleting it removes their sign-in, location history and check-ins, and signs their phone out. '
        + 'If you’d rather talk first, they can cancel the request themselves.' }));
      for (const m of asks) {
        const ago = timeAgo(m.deletion_requested_at);
        host.appendChild(el('div', { class: 'mc pend-c' }, [
          el('div', { class: 'mc-av', text: m.avatar || '🧒' }),
          el('div', { class: 'mc-main' }, [
            el('div', { class: 'mc-name', text: m.name || 'A child' }),
            el('div', { class: 'mc-st', text: ago ? 'Asked ' + (ago === 'Just now' ? 'just now' : ago) : '' })
          ]),
          el('div', { class: 'mc-actions' }, [
            el('button', { class: 'mc-act danger', dataset: { action: 'delete-child', id: m.id }, text: 'Delete account' })
          ])
        ]));
      }
    }
    if (!list.length) return;
    host.appendChild(el('div', { class: 'sec-h', text: 'Waiting for approval' }));
    host.appendChild(el('p', { class: 'note', text: 'They joined with an invite. Until you approve them they can’t see anyone, and nothing is shared from their phone.' }));
    for (const m of list) {
      const ago = timeAgo(m.created_at);
      host.appendChild(el('div', { class: 'mc pend-c' }, [
        el('div', { class: 'mc-av', text: m.avatar || '🙂' }),
        el('div', { class: 'mc-main' }, [
          el('div', { class: 'mc-name', text: m.name || 'Someone' }),
          el('div', { class: 'mc-st', text: ago ? 'Asked ' + (ago === 'Just now' ? 'just now' : ago) : '' })
        ]),
        el('div', { class: 'mc-actions' }, [
          el('button', { class: 'mc-act go', dataset: { action: 'approve-member', id: m.id }, text: 'Approve' }),
          el('button', { class: 'mc-act danger', dataset: { action: 'decline-member', id: m.id }, text: 'Decline' })
        ])
      ]));
    }
  }

  async function approveMember(t) {
    const id = t.dataset.id;
    const m = S.pending.find(x => x.id === id);
    t.disabled = true;
    const { error } = await S.sb.rpc('approve_member', { p_member_id: id });
    if (error) {
      t.disabled = false;
      toast(mapRpcError(error), 'err');
      // Most likely withdrawn or settled elsewhere: show what is true now.
      loadMembers();
      return;
    }
    S.pending = S.pending.filter(x => x.id !== id);
    if (m && !S.members.some(x => x.id === id)) S.members.push(Object.assign({}, m, { approved: true }));
    renderMembers();
    renderPins();
    toast('👋 ' + (m ? m.name : 'They') + ' can see the family now', 'ok');
  }

  async function deleteChildAccount(t) {
    const id = t.dataset.id;
    const m = S.members.find((x) => x.id === id);
    const name = m ? m.name : 'this child';
    if (!confirm('Delete ' + name + '’s account?\n\nThis deletes their sign-in on this family server, '
      + 'their location history and their check-ins, and signs their phone out. Places they added stay. '
      + 'It can’t be undone.')) return;
    t.disabled = true;
    const { error } = await S.sb.rpc('delete_child_account', { p_member_id: id });
    if (error) {
      t.disabled = false;
      toast(mapRpcError(error), 'err');
      loadMembers();
      return;
    }
    S.members = S.members.filter((x) => x.id !== id);
    renderMembers();
    renderPins();
    toast(name + '’s account was deleted', 'ok');
  }

  async function declineMember(t) {
    const id = t.dataset.id;
    const m = S.pending.find(x => x.id === id);
    const name = m ? m.name : 'them';
    // v19: declining deletes the account they made to ask, and changes the
    // invite code, as Remove does, so say both before, like Remove.
    const deletes = S.schemaVersion >= SCHEMA_WITH_DECLINE_DELETES;
    if (!confirm('Decline ' + name + '?\n\n' + (deletes
      ? 'They won’t be let in, and the account they made to ask is deleted. Your invite code '
        + 'changes too, so any invite you’ve sent that hasn’t been used stops working.'
      : 'They won’t be let in. If you don’t know who this is, also rotate your invite code '
        + '(Invite → Rotate code), so the invite they used stops working.'))) return;
    t.disabled = true;
    const { error } = await S.sb.rpc('decline_member', { p_member_id: id });
    if (error) {
      t.disabled = false;
      toast(mapRpcError(error), 'err');
      loadMembers();
      return;
    }
    S.pending = S.pending.filter(x => x.id !== id);
    renderMembers();
    if (deletes) S.keepCode = '';
    toast('Declined ' + name + (deletes ? '. Your invite code has changed.' : ''), 'ok');
  }

  // Settings → Approve new members, and the line about it on the Invite
  // sheet. keeps is not on the realtime channel, so both read it fresh.
  async function loadApproval() {
    if (!(S.schemaVersion >= SCHEMA_WITH_V17_ACCOUNTS) || !S.keepId) return null;
    const { data, error } = await S.sb.from('keeps').select('require_approval')
      .eq('id', S.keepId).maybeSingle();
    if (error || !data) return null;
    return !!data.require_approval;
  }

  const approvalNote = (on) => on
    ? 'On: someone who joins with an invite waits in the Family tab until an owner lets them in. Until then they see nobody and share nothing.'
    : 'Off: anyone with a valid invite joins straight away and can see everyone’s location.';

  async function renderApprovalSetting() {
    const block = $('approval-block');
    if (!block) return;
    if (!amOwner()) { block.style.display = 'none'; return; }
    block.style.display = 'block';
    const tog = $('approval-toggle');
    const note = $('approval-note');
    if (!tog || !note) return;
    tog.disabled = true;
    if (!(S.schemaVersion >= SCHEMA_WITH_V17_ACCOUNTS)) {
      tog.checked = false;
      note.textContent = 'Needs your family server updated (Family server, below).';
      return;
    }
    note.textContent = 'Checking…';
    const on = await loadApproval();
    if (on === null) { note.textContent = 'Couldn’t read this setting. Check your connection.'; return; }
    tog.checked = on;
    tog.disabled = false;
    note.textContent = approvalNote(on);
  }

  async function toggleApproval(t) {
    const on = !!t.checked;
    if (!on && !confirm('Turn off approval?\n\nAnyone with a valid invite will join straight away '
      + 'and see everyone’s location.')) { t.checked = true; return; }
    t.disabled = true;
    const { error } = await S.sb.rpc('set_require_approval', { p_keep_id: S.keepId, p_on: on });
    t.disabled = false;
    if (error) { t.checked = !on; toast(mapRpcError(error), 'err'); return; }
    const note = $('approval-note');
    if (note) note.textContent = approvalNote(on);
    toast(on ? 'New members now need approval' : 'Approval turned off', 'ok');
  }

  async function renderInviteApproval() {
    const line = $('inv-approval');
    if (!line) return;
    const on = await loadApproval();
    line.textContent = on === null ? ''
      : on ? 'Once they’ve joined, they wait in the Family tab for you to approve them.'
      : 'Anyone with this invite joins straight away. To check each person first, turn on Approve new members in Settings.';
    line.style.display = line.textContent ? 'block' : 'none';
  }

  /**
   * The only owner's way back, shown before the door shuts.
   *
   * This replaced a chain of confirm() -> navigator.share -> clipboard ->
   * prompt(), every link of which turned out to be unreliable inside the
   * Android WebView:
   *
   *   - navigator.share is not implemented in a plain WebView at all, so
   *     the chain always fell through to the clipboard.
   *   - navigator.clipboard.writeText rejects when the document does not
   *     hold focus, which is exactly the state a modal confirm() leaves it
   *     in. It worked on a second attempt and not a first, which is the
   *     worst kind of bug to be told about.
   *   - prompt(message, defaultValue) then showed an EMPTY box, because
   *     Capacitor's BridgeWebChromeClient.onJsPrompt builds its own
   *     EditText and never applies defaultValue. The last resort — the one
   *     whose entire job was to make sure nobody was stranded — handed
   *     over nothing.
   *
   * So the link is rendered into the page instead, where it is visible and
   * selectable whether or not any clipboard call succeeds, and copying is
   * a convenience rather than the delivery mechanism. The disconnect itself
   * lives on this sheet, so there is no path to it that skips the link.
   *
   * The link carries no join code, unlike the invite: whoever uses it
   * already has a membership and is reconnecting, not joining. The anon key
   * in it is public by design — RLS is the security.
   */
  function openDisconnectSheet() {
    const box = $('disc-link');
    if (box) box.textContent = buildSetupLink(null);
    const note = $('disc-note');
    if (note) {
      note.textContent = 'You are the only owner of ' + (S.keepName || 'this Keep') +
        ', so nobody else can create an invite link for you. This link is what '
        + 'connects a device back to your family server, so save it before you go, '
        + 'or you will need your Supabase project details to get back in.';
    }
    // Offered only where sharing can actually do something: the native
    // share sheet in the app, Web Share in a browser that has it.
    const shareBtn = $('disc-share');
    if (shareBtn) shareBtn.style.display = canShare() ? '' : 'none';

    const sheet = $('disc-sheet');
    const scrim = $('disc-scrim');
    showSheet(sheet);
    if (scrim) scrim.classList.add('on');
    document.body.classList.add('sheet-open');
  }

  function closeDisconnectSheet() {
    const sheet = $('disc-sheet');
    const scrim = $('disc-scrim');
    if (sheet) sheet.classList.remove('open', 'half', 'full');
    if (scrim) scrim.classList.remove('on');
    document.body.classList.remove('sheet-open');
  }

  async function copyReconnectLink() {
    const box = $('disc-link');
    if (!box) return;
    try {
      // The bare link and nothing else: this gets pasted straight into the
      // Connect screen's field, and any preamble is one more thing to trim
      // off by hand on a phone. The sheet already says what it is, on
      // screen, where the explanation belongs.
      if (await copyText(box.textContent)) { toast('Setup link copied', 'ok'); return; }
    } catch (_) { /* not focused, or no permission — try the old way */ }
    // execCommand is deprecated but works in the WebView, needs no
    // permission, and runs off this button's own tap rather than an
    // activation inherited through a dialog.
    const sel = window.getSelection();
    try {
      const range = document.createRange();
      range.selectNodeContents(box);
      sel.removeAllRanges();
      sel.addRange(range);
      if (document.execCommand('copy')) { toast('Setup link copied', 'ok'); return; }
    } catch (_) {}
    // Both refused. The link is on screen and now selected, so say what to
    // do rather than claiming a copy that did not happen.
    toast('Press and hold the link to copy it', 'err');
  }

  async function shareReconnectLink() {
    const r = await shareText('Roamkeep setup link', buildSetupLink(null));
    // Dismissing the share sheet is a decision; anything else means it
    // never happened, so fall back to the clipboard.
    if (r !== 'shared' && r !== 'cancelled') await copyReconnectLink();
  }

  async function disconnectFromSheet() {
    closeDisconnectSheet();
    await confirmAndDisconnect(true);
  }

  /**
   * Hands this device back: clears the stored family server, signs out, and
   * disarms every native watcher, leaving the app on the Connect screen.
   *
   * Before any of that it marks the member row offline with a status that
   * says so, because until 4.8.4 disconnecting wrote NOTHING to the
   * database. 'online' stayed true, so the rest of the family kept seeing
   * the green dot, and last_seen merely aged — which is exactly what a flat
   * battery, no signal, and an OS-killed foreground service all look like.
   * A deliberate opt-out was indistinguishable from the app being broken,
   * and got chased as a fault.
   *
   * The control is deliberately ungated — a member marked as a child can
   * reach it — and that should not change. Gating it would be
   * unenforceable, since whoever holds the phone can uninstall, revoke
   * location, or turn on airplane mode; the same reasoning is already
   * written on the member DELETE policy and on pause_member. And a
   * location app that is hard to switch off from the tracked device is an
   * app that is better at coercive control, which the terms forbid. The
   * defect here was never the permission, it was the silence: fix it by
   * disclosure, not by enforcement.
   *
   * Two limits, both accepted rather than chased:
   *   - it only covers the in-app path. An uninstall writes nothing at all,
   *     and nothing on the device can make it.
   *   - it is best-effort, exactly like the same write in signOut().
   *     Disconnecting with no signal stays silent.
   * The point is to turn the common, honest case from "looks broken" into
   * "says what happened", not to make severance detectable in every case.
   *
   * The confirmation also says how to get back, because this is a one-way
   * door: the stored config is gone and the Connect screen wants a setup
   * link. See the sole-owner note in the body for who can supply one.
   */
  async function disconnectBackend() {
    // Only an owner can create an invite link (openInvite refuses everyone
    // else), so the ONLY owner is the one person in a Keep with nobody to
    // ask for a way back in. Everyone else can be sent a fresh link; they
    // would have to recover their project URL and anon key from the
    // Supabase dashboard by hand.
    //
    // Offer them the link rather than taking the button away. Disconnect is
    // also how you strip your credentials off a phone you are selling or
    // handing on — the distinction leaveKeep() draws — and that must never
    // be unavailable to anyone, least of all the person whose session has
    // the most reach. Nothing here is destructive: the membership, history
    // and check-ins all survive, so this is a lockout to avoid, not a loss.
    const me = myMember();
    const owners = S.members.filter(m => m.role === 'owner').length;
    const soleOwner = !!me && me.role === 'owner' && owners <= 1;

    // The sole owner goes through the sheet, which carries the link and
    // the disconnect button together — so there is no route to the
    // disconnect that skips being handed the way back.
    //
    // Settings has to close first. Every .sheet shares z-index 60, so two
    // open at once are ordered by their position in the DOM — and
    // #settings-sheet is written after #disc-sheet, so it painted on top
    // and the new sheet was invisible until Settings was dismissed. They
    // would also fight over body.sheet-open, which each one clears on
    // close. One sheet at a time is the fix and the right behaviour.
    if (soleOwner) { closeSettings(); openDisconnectSheet(); return; }

    await confirmAndDisconnect(false);
  }

  async function confirmAndDisconnect(soleOwner) {
    // Not in a Keep here (the Keep screen's "Use a different family
    // server"): nothing is shared and there is no family to tell.
    const text = !S.myId
      ? 'Disconnect from this family server?\n\nYou will be signed out. You can '
        + 'then open another invite, or set up a new family.'
      : 'Disconnect from this family server?\n\n'
        + 'You will be signed out and this device will stop sharing location '
        + 'until you connect again. ' + (soleOwner
            ? 'Only your own setup link can bring it back.'
            : 'To connect again you will need a setup link from an owner.')
        + '\n\nYour family will see that this device was disconnected.\n\n'
        + 'Nothing on the server is deleted.';
    if (!confirm(text)) return;
    // Own row, and neither column is covered by _roamkeep_guard_member_cols
    // (v14 guards role/member_type/paused_until/keep_id/user_id), so the RLS
    // policy and the trigger both permit this. It has to happen BEFORE
    // signOut() — afterwards there is no session left to write with.
    // 4.11.1: a resolved write is not a successful one. postgrest-js resolves
    // { error } offline, and the confirmation above promises the family will
    // see this, so find out whether they will.
    let told = !S.myId;
    if (S.myId) {
      try {
        const { error } = await S.sb.from('keep_members')
          .update({ online: false, status: STATUS_DISCONNECTED })
          .eq('id', S.myId);
        told = !error;
      } catch (_) {}
    }
    const NG = nativeGeo();
    if (NG) {
      // clearAll wipes stored auth + places + the pending queue, which is
      // exactly right here (unlike a pause, where it would be destructive).
      try { await NG.clearAll(); } catch (_) {}
      try { await NG.stopLocationUpdates(); } catch (_) {}
    }
    S._nativeGeoReady = false;
    S._nativeLocReady = false;
    unsubscribeTrail();
    // 'local' — this device only. See signOut(): the global default would
    // also sign out the phone this one is usually being replaced BY.
    // signOutHere also removes the stored session if the server can't be
    // reached (4.11.1): "clears the app's stored credentials" must hold
    // offline too.
    await signOutHere();
    if (S.channel) { try { S.sb.removeChannel(S.channel); } catch (_) {} S.channel = null; }
    await clearBackendConfig();
    if (!told) {
      alert('This device is disconnected, but your family could not be told: it has no '
        + 'connection right now. To them it will look as if this phone has stopped updating.');
    }
    // Full reload is the honest way to reset every module-level cache
    // (client, session, member state) rather than hand-clearing each.
    location.reload();
  }

  // ── BOOT ───────────────────────────────────────────────────────
  async function boot() {
    renderStaticIcons();
    initSheets();
    initKeyboardInsets();
    await configureNativeChrome();
    setMsg('Loading…');
    if (!window.supabase || !window.supabase.createClient) {
      fatal('Supabase not available. Make sure supabase.js is uploaded.');
      return;
    }
    // Events first: the Connect screen below needs its buttons live even
    // when there is no backend and therefore no Supabase client at all.
    bindEvents();
    initServiceWorker();
    bindSetupLinkHandler();

    const cfg = await loadBackendConfig();
    if (!cfg) {
      // No family server yet — this is a fresh Play Store install, or one
      // whose phone setup was interrupted (refreshProvisionResume offers to
      // finish it).
      await refreshProvisionResume();
      show('s-connect');
      drainSetupLink();
      return;
    }
    if (cfg.fresh && isNative()) {
      pvReopenReady(cfg);
      drainSetupLink();
      return;
    }
    await startWithBackend(cfg);
    drainSetupLink();
  }

  // Everything from "we know which Supabase to talk to" onwards. Split out
  // of boot() so the Connect screen can call it after a successful scan
  // without a page reload.
  async function startWithBackend(cfg) {
    SB_URL = cfg.url;
    SB_KEY = cfg.anonKey;
    S.inviteCode = cfg.code || null;
    // The person who just built this server, with no account on it yet:
    // told what comes next on the sign-in and Keep screens.
    S.founder = !!cfg.fresh;
    show('s-load');
    setMsg('Connecting to your family server…');

    S.sb = window.supabase.createClient(SB_URL, SB_KEY, {
      auth: {
        storage: buildAuthStorage(),
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: false
      }
    });
    // Before anything reads or writes a table: is this database new
    // enough for this build? Runs pre-auth deliberately —
    // roamkeep_schema_version() is anon-callable precisely so the answer
    // arrives before we have asked anyone to sign in to a database we
    // then refuse to use.
    setMsg('Checking your family server…');
    if (!(await checkSchemaCompatible())) return;

    // Terms before anything is collected. Deliberately after the schema
    // check — there is no point asking someone to agree to use an app
    // that is about to tell them it cannot run against their database.
    //
    // Gated on the VERSION, not a boolean, so materially changed terms
    // ask again on next open. Existing members upgrading into this
    // release see it once, which is the intent: they have not agreed to
    // anything yet either.
    if ((await loadTermsAccepted()) < TERMS_VERSION) {
      await askTerms();
    }

    setMsg('Checking session…');

    S.sb.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT') {
        S.authHandled = false;
        S.user = null;
        show('s-auth');
        return;
      }
      // supabase-js refreshes the JWT automatically every ~55 min.
      // Mirror the new pair into the native plugin's prefs so the
      // broadcast receiver uses a valid token next time it fires.
      if ((event === 'TOKEN_REFRESHED' || event === 'USER_UPDATED') && session) {
        pushNativeTokens();
        return;
      }
      if ((event === 'SIGNED_IN' || event === 'INITIAL_SESSION') && session?.user && !S.authHandled) {
        S.authHandled = true;
        S.user = session.user;
        // The new server has an account now, so a relaunch goes the
        // ordinary way. S.founder stays for this run, for the Keep screen.
        const fn = $('auth-founder');
        if (fn) fn.style.display = 'none';
        if (cfg.fresh) {
          cfg.fresh = false;
          saveBackendConfig({ url: SB_URL, anonKey: SB_KEY, code: S.inviteCode });
        }
        setMsg('Loading your Keep…');
        // keeps(id,name) — NOT the invite code. Every member used to fetch it
        // here, which made "only owners see the code" a UI rule and nothing
        // more; owners now read it through get_invite() when they open
        // Invite. Ordered, because an account created before schema v16 may
        // hold two memberships, and an unordered limit(1) could open a
        // different family on different launches.
        S.sb.from('keep_members').select('*,keeps(id,name)')
          .eq('user_id', S.user.id).order('created_at').limit(1)
          .then(({ data, error }) => {
            if (error) { fatal('Error loading Keep: ' + error.message); return; }
            if (data && data.length > 0) {
              const m = data[0];
              S.keepId = m.keep_id;
              S.keepCode = '';
              S.keepName = m.keeps.name;
              S.myId = m.id;
              // Fire-and-forget: no-ops unless this user is the owner and
              // the URL is still unset. Never gates the app opening.
              ensureProjectUrl();
              launchApp();
            } else {
              // Signed in, but in no Keep: never joined, left, or REMOVED by
              // an owner. In the last case the native pipeline was still
              // running for the old membership — foreground service, GPS,
              // geofences — posting rows the server refused, on a phone now
              // showing the join screen. Tear it down; joining re-arms it.
              // v17 adds a fourth case, waiting for an owner's approval,
              // which this query cannot see (resolveNoMembership).
              teardownNative();
              resolveNoMembership();
            }
          })
          .catch(e => fatal('Error: ' + e.message));
      }
    });

    const { data } = await S.sb.auth.getSession();
    if (!data.session) {
      show('s-auth');
      // Nobody has an account on a server this phone has just built.
      const note = $('auth-founder');
      if (note) note.style.display = S.founder ? 'block' : 'none';
      if (S.founder) authTab('up');
    }
  }

  // Service worker is for the PWA only.
  // Inside a Capacitor APK, assets live in the APK bundle — caching
  // them in a SW gives zero benefit and guarantees stale-file bugs
  // on every APK upgrade (the old cache intercepts fetches for
  // index.html / app.js and returns the previous build).
  // Runs regardless of whether a backend is configured, so a PWA sitting
  // on the Connect screen still installs correctly.
  async function initServiceWorker() {
    if (!('serviceWorker' in navigator)) return;
    if (isNative()) {
      // Recover any device that installed a SW from a pre-fix APK.
      try {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map(r => r.unregister()));
        if (window.caches) {
          const keys = await caches.keys();
          await Promise.all(keys.map(k => caches.delete(k)));
        }
      } catch (_) { /* best-effort */ }
    } else {
      navigator.serviceWorker.register('sw.js').catch(() => {});
    }
  }

  boot();
})();
