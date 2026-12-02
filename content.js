// HLTV Live Preview — adds live map scores to HLTV's matchup-details popups.
//
// The popup (.matchup-details-popup) only lists "Maps" once a match has a result.
// For a live match, we fetch the match page (finished map scores, map list,
// scorebot id) and subscribe to HLTV's scorebot socket for the current map's
// round score.
(() => {
  'use strict';

  const PAGE_REFRESH_MS = 30_000; // re-fetch the match page while a popup is open
  const IDLE_CLOSE_MS = 10_000; // close the scorebot socket this long after the popup is gone
  const LOG = (...a) => console.debug('[hltv-live-preview]', ...a);

  /** matchId -> state */
  const matches = new Map();

  // ---------------------------------------------------------------- match page

  async function fetchMatchPage(url) {
    const res = await fetch(url, { credentials: 'include' });
    if (!res.ok) throw new Error(`match page HTTP ${res.status}`);
    return parseMatchDoc(new DOMParser().parseFromString(await res.text(), 'text/html'));
  }

  const readScore = (el) => {
    const n = parseInt(el?.textContent.trim(), 10);
    return Number.isFinite(n) ? n : null;
  };

  // Real map holders only (skip the "simulated veto" boxes).
  const mapHolders = (doc) => [...doc.querySelectorAll('.mapholder:not(.simulated-map)')];
  const readHolder = (m) => ({
    name: m.querySelector('.mapname')?.textContent.trim() || 'TBA',
    s1: readScore(m.querySelector('.results-left .results-team-score')),
    s2: readScore(m.querySelector('.results-right .results-team-score')),
  });

  function parseMatchDoc(doc) {
    const sb = doc.querySelector('#scoreboardElement');
    const teamId = (n) =>
      Number(sb?.dataset[`team${n}Id`]) ||
      Number(doc.querySelector(`.team${n}-gradient a[href^="/team/"]`)?.getAttribute('href').split('/')[2]) ||
      null;
    const teamName = (n) =>
      sb?.dataset[`team${n}Name`] || doc.querySelector(`.team${n}-gradient .teamName`)?.textContent.trim() || '';

    const maps = mapHolders(doc).map(readHolder);

    return {
      status: doc.querySelector('.timeAndEvent .countdown, .countdown')?.textContent.trim() || '',
      team1: { id: teamId(1), name: teamName(1) },
      team2: { id: teamId(2), name: teamName(2) },
      maps,
      scorebot: sb
        ? {
            urls: (sb.dataset.scorebotUrl || '').split(',').map((s) => s.trim()).filter(Boolean),
            id: sb.dataset.scorebotId,
          }
        : null,
    };
  }

  // ------------------------------------------------------------------ scorebot

  /** Minimal socket.io client (engine.io v3/v4 over plain WebSocket). */
  class Scorebot {
    constructor(urls, listId, onScoreboard) {
      this.urls = urls.length ? urls : ['https://scorebot-lb.hltv.org'];
      this.listId = listId;
      this.onScoreboard = onScoreboard;
      this.attempt = 0;
      this.closed = false;
      this.connect();
    }

    connect() {
      if (this.closed) return;
      const base = this.urls[this.attempt % this.urls.length].replace(/^http/, 'ws').replace(/\/+$/, '');
      const eio = this.attempt % 2 === 0 ? 4 : 3;
      const ws = (this.ws = new WebSocket(`${base}/socket.io/?EIO=${eio}&transport=websocket`));
      let gotData = false;

      ws.onmessage = (e) => {
        const msg = String(e.data);
        if (msg[0] === '0') {
          // engine.io open
          const { pingInterval = 25000 } = JSON.parse(msg.slice(1) || '{}');
          if (eio === 4) ws.send('40');
          else this.pingTimer = setInterval(() => ws.readyState === 1 && ws.send('2'), pingInterval);
        } else if (msg === '2') {
          ws.send('3'); // EIO4: server ping -> client pong
        } else if (msg.startsWith('40')) {
          ws.send('42' + JSON.stringify(['readyForMatch', JSON.stringify({ token: '', listId: this.listId })]));
        } else if (msg.startsWith('42')) {
          let name, data;
          try {
            [name, data] = JSON.parse(msg.slice(2));
            if (typeof data === 'string') data = JSON.parse(data);
          } catch {
            return;
          }
          if (name === 'scoreboard' && data) {
            gotData = true;
            this.attempt = 0;
            this.onScoreboard(data);
          }
        }
      };
      ws.onclose = () => {
        clearInterval(this.pingTimer);
        if (this.closed) return;
        if (!gotData) this.attempt++;
        const delay = Math.min(30_000, 1000 * 2 ** Math.min(this.attempt, 5));
        this.retryTimer = setTimeout(() => this.connect(), delay);
      };
      ws.onerror = () => {};
    }

    close() {
      this.closed = true;
      clearTimeout(this.retryTimer);
      clearInterval(this.pingTimer);
      try {
        this.ws?.close();
      } catch {}
    }
  }

  // --------------------------------------------------------------------- state

  function getState(matchId, url) {
    let st = matches.get(matchId);
    if (!st) {
      st = { id: matchId, url, page: null, live: null, popups: new Set(), lastSeen: Date.now() };
      matches.set(matchId, st);
    }
    return st;
  }

  async function refresh(st) {
    if (st.loading) return;
    st.loading = true;
    try {
      st.page = await fetchMatchPage(st.url);
      st.fetchedAt = Date.now();
      st.error = null;
      const sb = st.page.scorebot;
      if (!st.socket && sb?.id && isLive(st.page)) {
        st.socket = new Scorebot(sb.urls, Number(sb.id) || sb.id, (data) => {
          const prevMap = st.live?.mapName;
          st.live = data;
          // A new map started: the previous one is finished, pull fresh results.
          if (prevMap && data.mapName !== prevMap) refresh(st);
          renderAll(st);
        });
      }
    } catch (err) {
      st.error = err;
      LOG('fetch failed', st.url, err);
    } finally {
      st.loading = false;
      renderAll(st);
    }
  }

  const isLive = (page) => /live/i.test(page.status);

  // -------------------------------------------------------------------- render

  const normMap = (s) => String(s || '').toLowerCase().replace(/^de_|^cs_/, '').replace(/[^a-z0-9]/g, '');

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  /**
   * HLTV writes partial scores into the map boxes at halftime, so "has a number"
   * doesn't mean "finished". Use the CS2 win condition instead (MR12, OT MR3).
   */
  function isFinal(a, b, live) {
    if (a == null || b == null) return false;
    const reg = live?.regulationHalfLength || 12;
    const ot = live?.overtimeHalfLength || 3;
    const hi = Math.max(a, b), lo = Math.min(a, b);
    if (hi === reg + 1) return lo < reg;
    return hi > reg + 1 && (hi - reg - 1) % ot === 0 && hi - lo >= 2;
  }

  /** Scorebot round score as [team1, team2]. */
  function liveScore(live, team1, team2) {
    let t1 = live.counterTerroristScore, t2 = live.terroristScore;
    const ctIsTeam2 =
      (team2.id && live.ctTeamId === team2.id) ||
      (!team1.id && normMap(live.ctTeamName) === normMap(team2.name));
    return ctIsTeam2 ? [t2, t1] : [t1, t2];
  }

  /**
   * Picks the map that is being played: the not-yet-finished map named by the
   * scorebot, else the first unfinished one (maps not announced yet).
   */
  function findLiveIndex(maps, live) {
    if (!live) return maps.findIndex((m) => !m.done && m.s1 != null); // halftime partial score
    const key = normMap(live.mapName);
    const i = maps.findIndex((m) => !m.done && normMap(m.name) === key);
    if (i >= 0 || maps.some((m) => m.done && normMap(m.name) === key)) return i;
    return maps.findIndex((m) => !m.done);
  }

  /** Works out per-map rows, including the live round score. */
  function buildRows(st) {
    const { page, live } = st;
    const rows = page.maps.map((m) => ({ ...m, live: false, done: isFinal(m.s1, m.s2, live) }));

    if (isLive(page)) {
      const row = rows[findLiveIndex(rows, live)];
      if (row) {
        row.live = true;
        if (live) {
          [row.s1, row.s2] = liveScore(live, page.team1, page.team2);
          Object.assign(row, { round: live.currentRound, state: live.currentRoundState });
          if (row.name === 'TBA') row.name = prettyMap(live.mapName);
        }
      }
    }
    return rows;
  }

  const prettyMap = (s) => String(s).replace(/^(de|cs)_/, '').replace(/^./, (c) => c.toUpperCase());

  function renderMaps(st) {
    const wrap = el('div', 'hlp-maps');
    const header = el('div', 'matchup-details-content-header');
    header.append(el('div', 'matchup-details-content-title', 'Maps'));
    wrap.append(header);

    if (!st.page) {
      wrap.append(el('div', 'hlp-note', st.error ? 'Could not load live scores' : 'Loading live scores…'));
      return wrap;
    }

    for (const r of buildRows(st)) {
      const row = el('div', 'matchup-details-map' + (r.live ? ' hlp-live-map' : ''));
      const done = r.done && !r.live;
      const cls = (mine, other) =>
        done ? (mine > other ? ' winner' : mine < other ? ' loser' : '') : r.live ? (mine > other ? ' hlp-leading' : '') : ' hlp-pending';
      const name = el('div', 'matchup-details-map-name');
      if (r.live) {
        name.append(el('span', 'hlp-live-dot'), document.createTextNode(r.name));
        if (r.round) name.title = r.state === 'warmup' ? 'Warmup' : `Round ${r.round}`;
      } else name.textContent = r.name;
      row.append(
        el('div', 'matchup-details-map-score team1' + cls(r.s1, r.s2), r.s1 ?? '-'),
        name,
        el('div', 'matchup-details-map-score team2' + cls(r.s2, r.s1), r.s2 ?? '-'),
      );
      wrap.append(row);
    }
    return wrap;
  }

  function seriesScore(st) {
    let a = 0, b = 0;
    for (const m of buildRows(st)) {
      if (!m.done || m.live) continue;
      if (m.s1 > m.s2) a++;
      else if (m.s2 > m.s1) b++;
    }
    return [a, b];
  }

  function renderPopup(st, popup) {
    const content = popup.querySelector('.matchup-details-content');
    if (!content) return;

    // HLTV already shows maps (finished match) or nothing worth adding (upcoming).
    const showable = !st.page || isLive(st.page) || st.page.maps.some((m) => m.s1 != null);
    let wrap = content.querySelector(':scope > .hlp-maps');
    if (!showable) {
      wrap?.remove();
      return;
    }
    const fresh = renderMaps(st);
    if (wrap) wrap.replaceWith(fresh);
    else content.prepend(fresh);

    // Header: replace "VS" with the live series score.
    const vs = popup.querySelector('.matchup-details-header > .matchup-details-vs');
    if (vs && st.page) {
      const [a, b] = seriesScore(st);
      let score = popup.querySelector('.matchup-details-header > .hlp-series');
      if (!score) {
        score = el('div', 'matchup-details-score hlp-series');
        vs.after(score);
        vs.classList.add('hlp-hidden');
      }
      score.replaceChildren(
        el('div', 'matchup-details-team-score' + (a > b ? ' hlp-leading' : ''), a),
        document.createTextNode(' : '),
        el('div', 'matchup-details-team-score' + (b > a ? ' hlp-leading' : ''), b),
      );
    }
  }

  function renderAll(st) {
    for (const p of st.popups) {
      if (p.isConnected) renderPopup(st, p);
      else st.popups.delete(p);
    }
  }

  // ---------------------------------------------------------------- match page
  // HLTV only refreshes the map boxes at the top of a match page every half;
  // keep the live one in sync with the scorebot and mark it with the live dot.

  function enhanceMatchPage() {
    if (!/^\/matches\/\d+\//.test(location.pathname)) return;
    const page = parseMatchDoc(document);
    if (!page.scorebot?.id || !isLive(page)) return;

    const update = (live) => {
      const holders = mapHolders(document);
      const maps = holders.map((h) => {
        const m = readHolder(h);
        return { ...m, done: isFinal(m.s1, m.s2, live) };
      });
      const idx = findLiveIndex(maps, live);
      holders.forEach((h, i) => markHolder(h, i === idx ? liveScore(live, page.team1, page.team2) : null, live));
    };
    new Scorebot(page.scorebot.urls, Number(page.scorebot.id) || page.scorebot.id, update);
  }

  function markHolder(holder, score, live) {
    const left = holder.querySelector('.results-left .results-team-score');
    const right = holder.querySelector('.results-right .results-team-score');
    const name = holder.querySelector('.mapname');
    let dot = name?.querySelector('.hlp-live-dot');

    if (!score) {
      dot?.remove();
      holder.classList.remove('hlp-live-holder');
      left?.classList.remove('hlp-leading');
      right?.classList.remove('hlp-leading');
      return;
    }
    holder.classList.add('hlp-live-holder');
    if (name && !dot) name.prepend((dot = el('span', 'hlp-live-dot')));
    if (dot) dot.title = live.currentRoundState === 'warmup' ? 'Warmup' : `Live · round ${live.currentRound}`;
    const [a, b] = score;
    if (left && left.textContent !== String(a)) left.textContent = a;
    if (right && right.textContent !== String(b)) right.textContent = b;
    left?.classList.toggle('hlp-leading', a > b);
    right?.classList.toggle('hlp-leading', b > a);
  }

  enhanceMatchPage();

  // ----------------------------------------------------------- popup discovery

  function scan() {
    for (const popup of document.querySelectorAll('.matchup-details-popup')) {
      const link = popup.querySelector('a.match-link-button[href*="/matches/"], .match-link a[href*="/matches/"]');
      const m = link?.getAttribute('href').match(/\/matches\/(\d+)/);
      if (!m) continue;
      const content = popup.querySelector('.matchup-details-content');
      // Native maps present -> HLTV already shows results; leave it alone.
      if (content?.querySelector('.matchup-details-map:not(.hlp-maps *)')) continue;

      const matchId = m[1];
      if (popup.dataset.hlpMatch === matchId && content?.querySelector(':scope > .hlp-maps')) continue;
      popup.dataset.hlpMatch = matchId;

      const st = getState(matchId, new URL(link.getAttribute('href'), location.origin).href);
      st.popups.add(popup);
      st.lastSeen = Date.now();
      renderPopup(st, popup);
      if (!st.page || Date.now() - st.fetchedAt > PAGE_REFRESH_MS) refresh(st);
    }
  }

  let scheduled = false;
  new MutationObserver(() => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      scan();
    });
  }).observe(document.body, { childList: true, subtree: true });
  scan();

  // Housekeeping: periodic refresh while visible, close sockets when idle.
  setInterval(() => {
    const now = Date.now();
    for (const st of matches.values()) {
      for (const p of st.popups) if (!p.isConnected) st.popups.delete(p);
      if (st.popups.size) {
        st.lastSeen = now;
        if (now - (st.fetchedAt || 0) > PAGE_REFRESH_MS) refresh(st);
      } else if (now - st.lastSeen > IDLE_CLOSE_MS) {
        st.socket?.close();
        matches.delete(st.id);
      }
    }
  }, 2000);
})();
