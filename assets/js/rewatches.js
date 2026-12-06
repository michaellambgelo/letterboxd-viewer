/* Rewatches page: every film logged more than once, the films first seen
 * before the diary, and how each number is computed from an export.
 *
 * Static consumer of data/rewatches.json (compute_stats.compute_rewatches).
 * The year selector lives in the hash (#year=2024) so a view can be linked.
 * Year view: films with at least one rewatch logged that year, ranked by that
 * year's logs. "Films watched", the by-year chart and the undiaried list are
 * lifetime only (watched.csv has no dates) and are labelled so.
 */

(function () {
  'use strict';

  const { escapeHtml, formatShortDate, safeUrl } = window.LBV;
  const $ = (id) => document.getElementById(id);
  const fmt = (n) => Number(n).toLocaleString('en-US');
  const pct = (part, whole) => (whole ? Math.round((part / whole) * 100) : 0);
  const monthYear = (d) => formatShortDate(d, { month: 'short', year: 'numeric' });
  const plural = (n, one, many) => `${fmt(n)} ${n === 1 ? one : many || one + 's'}`;

  let data = null;
  // Date-strip scale, in ms. Linear from `cut` to `end` across most of the
  // strip. When the diary has sparse early years, everything before `cut`
  // (Jan 1 of the first year with SPARSE_LOGS logs) is compressed into the
  // first PRE_SLOT percent, a shaded slot, so a handful of old logs
  // don't push every other tick into the right third.
  let scale = null; // { start, end, cut } — cut is null when nothing is compressed
  const SPARSE_LOGS = 50;
  const PRE_SLOT = 10;

  function buildScale() {
    const start = parseDay(data.dateRange.earliest);
    const end = Math.max(parseDay(data.dateRange.latest), start + 86400000);
    const firstDense = Object.keys(data.byYear).sort().find((y) => data.byYear[y].logs >= SPARSE_LOGS);
    const cut = firstDense ? new Date(Number(firstDense), 0, 1).getTime() : null;
    return { start, end, cut: cut && cut > start && cut < end ? cut : null };
  }

  // Position of a moment along the strip, 0–100.
  function pos(t) {
    if (scale.cut === null) return ((t - scale.start) / (scale.end - scale.start)) * 100;
    if (t < scale.cut) {
      // Stop short of the slot's edge so an old tick never sits on it.
      return ((t - scale.start) / (scale.cut - scale.start)) * (PRE_SLOT - 2);
    }
    return PRE_SLOT + ((t - scale.cut) / (scale.end - scale.cut)) * (100 - PRE_SLOT);
  }

  function parseDay(d) {
    const [y, m, day] = d.split('-').map(Number);
    return new Date(y, m - 1, day).getTime();
  }

  function yearFromHash() {
    const m = /(?:^|[#&])year=(\d{4})/.exec(window.location.hash);
    return m && data.byYear[m[1]] ? m[1] : 'lifetime';
  }

  // ---- stat cards -------------------------------------------------------

  function card(value, label, formula, accent) {
    return `<div class="stat-card">
      <div class="stat-value${accent ? ' ' + accent : ''}">${escapeHtml(value)}</div>
      <div class="stat-label">${escapeHtml(label)}</div>
      <div class="rw-formula">${formula}</div>
    </div>`;
  }

  function renderCards(year) {
    const t = data.totals;
    let html;
    if (year === 'lifetime') {
      html = [
        card(fmt(t.rewatchLogs), 'Rewatch logs',
          `diary rows with <code>Rewatch</code> = Yes &middot; ${pct(t.rewatchLogs, t.logs)}% of ${fmt(t.logs)} logs`, 'accent-green'),
        card(fmt(t.filmsRewatched), 'Films rewatched',
          `distinct films (title + year) among those rows &middot; ${pct(t.filmsRewatched, t.filmsWatched)}% of ${fmt(t.filmsWatched)} films`),
        card(fmt(t.filmsLoggedTwice), 'Logged 2+ times', 'films with two or more diary rows'),
        card(fmt(t.seenBeforeDiary), 'Seen before the diary', 'films whose first diary row is already a rewatch', 'accent-blue'),
      ];
    } else {
      const y = data.byYear[year];
      const films = filmsForYear(year);
      const twice = films.filter((f) => f.yearCount >= 2).length;
      const firstSeen = data.films.filter((f) => f.watches[0].date.startsWith(year) && f.watches[0].rewatch).length;
      html = [
        card(fmt(y.rewatchLogs), `Rewatch logs in ${year}`,
          `${pct(y.rewatchLogs, y.logs)}% of ${fmt(y.logs)} logs that year`, 'accent-green'),
        card(fmt(y.filmsRewatched), 'Films rewatched', `distinct films with a rewatch row dated ${year}`),
        card(fmt(twice), `Logged 2+ times in ${year}`, `films with two or more diary rows dated ${year}`),
        card(fmt(firstSeen), 'Seen before the diary', `films whose first diary row, dated ${year}, is already a rewatch`, 'accent-blue'),
      ];
    }
    $('rw-cards').innerHTML = html.join('');
  }

  // ---- definitions ------------------------------------------------------

  function renderDefinitions() {
    const t = data.totals;
    const multiFirstRewatch = t.seenBeforeDiary - t.loggedOnceAsRewatch;
    const top = data.films[0] || { filmTitle: 'one film', rewatchLogs: 0 };
    const rows = [
      ['Films watched', fmt(t.filmsWatched),
        `${fmt(t.filmsLogged)} films with at least one diary row + ${fmt(t.undiaried)} marked watched with no diary row. Every film in <code>watched.csv</code>, plus any logged since the export.`],
      ['Logs', fmt(t.logs), 'Rows in <code>diary.csv</code>, plus entries from my RSS feed logged after the export. A film watched three times is three logs.'],
      ['Rewatch logs', fmt(t.rewatchLogs),
        `Logs with <code>Rewatch</code> = Yes. ${pct(t.rewatchLogs, t.logs)}% of logs, but ${escapeHtml(top.filmTitle)} alone adds ${fmt(top.rewatchLogs)} of them, so this counts viewings, not films.`],
      ['Films rewatched', fmt(t.filmsRewatched),
        `${fmt(t.filmsLoggedTwice)} logged two or more times + ${fmt(t.loggedOnceAsRewatch)} logged once, marked as a rewatch. ${pct(t.filmsRewatched, t.filmsWatched)}% of films watched: the honest "share of films" number.`],
      ['Seen before the diary', fmt(t.seenBeforeDiary),
        `Films whose first diary row is already a rewatch: ${fmt(t.loggedOnceAsRewatch)} logged once + ${fmt(multiFirstRewatch)} logged again later. The first viewing happened before I kept a diary.`],
      ['Watched, never logged', fmt(t.undiaried),
        'In <code>watched.csv</code> with no diary row: marked watched before the diary existed. No dates, so they can’t count as rewatches.'],
    ];
    $('rw-defs').innerHTML = rows.map(([term, value, def]) => `
      <div class="rw-def">
        <dt><span class="rw-def-value">${escapeHtml(value)}</span> ${escapeHtml(term)}</dt>
        <dd>${def}</dd>
      </div>`).join('');
  }

  // ---- by year ----------------------------------------------------------

  function renderYears(selected) {
    const years = Object.keys(data.byYear);
    $('rw-years').innerHTML = years.map((year) => {
      const y = data.byYear[year];
      const share = pct(y.rewatchLogs, y.logs);
      const sparse = y.logs < SPARSE_LOGS;
      return `<li>
        <button type="button" class="rw-year-row${year === selected ? ' active' : ''}${sparse ? ' sparse' : ''}"
          data-year="${year}" aria-pressed="${year === selected}">
          <span class="rw-year-label">${year}</span>
          <span class="rw-bar" aria-hidden="true"><span class="rw-bar-fill" style="width:${share}%"></span></span>
          <span class="rw-year-value">${share}% <span class="rw-year-detail">${fmt(y.rewatchLogs)} of ${fmt(y.logs)}${sparse ? ' &middot; sparse' : ''}</span></span>
        </button>
      </li>`;
    }).join('');
  }

  // ---- film list --------------------------------------------------------

  function filmsForYear(year) {
    return data.films
      .map((f) => {
        const inYear = f.watches.filter((w) => w.date.startsWith(year));
        return { ...f, yearCount: inYear.length, yearRewatches: inYear.filter((w) => w.rewatch).length };
      })
      .filter((f) => f.yearRewatches > 0)
      .sort((a, b) => b.yearCount - a.yearCount || b.count - a.count
        || b.watches[b.watches.length - 1].date.localeCompare(a.watches[a.watches.length - 1].date));
  }

  const longDate = (d) => formatShortDate(d, { month: 'short', day: 'numeric', year: 'numeric' });
  const stars = (r) => (r ? window.LBV.ratingToStars(r) : '');

  // One tick per diary entry, each a link to that entry on Letterboxd.
  function strip(film, year) {
    const ticks = film.watches.map((w) => {
      const left = pos(parseDay(w.date));
      const cls = ['rw-tick', w.rewatch ? 'rw' : 'first'];
      if (year !== 'lifetime' && !w.date.startsWith(year)) cls.push('dim');
      const label = `${longDate(w.date)}${w.rewatch ? ' (rewatch)' : ''}`;
      const href = safeUrl(w.link);
      return href
        ? `<a class="${cls.join(' ')}" style="left:${left.toFixed(2)}%" href="${escapeHtml(href)}" target="_blank" rel="noopener" title="${escapeHtml(label)}" aria-label="${escapeHtml(film.filmTitle + ', ' + label)}"></a>`
        : `<span class="${cls.join(' ')}" style="left:${left.toFixed(2)}%" title="${escapeHtml(label)}"></span>`;
    }).join('');
    return `<span class="rw-strip${scale.cut === null ? '' : ' has-break'}">${ticks}</span>`;
  }

  // Every diary entry for the film, newest first, each linking to that entry.
  function entries(film, year) {
    const items = film.watches.slice().reverse().map((w) => {
      const href = safeUrl(w.link);
      const date = escapeHtml(longDate(w.date));
      const bits = [
        href ? `<a href="${escapeHtml(href)}" target="_blank" rel="noopener">${date}</a>` : date,
        w.rewatch ? '<span class="rw-entry-tag rw">rewatch</span>' : '<span class="rw-entry-tag first">first in diary</span>',
        w.rating ? `<span class="rw-entry-stars">${escapeHtml(stars(w.rating))}</span>` : '',
        w.review ? '<span class="rw-entry-tag review"><i class="fas fa-align-left" aria-hidden="true"></i> review</span>' : '',
      ];
      const dim = year !== 'lifetime' && !w.date.startsWith(year) ? ' class="dim"' : '';
      return `<li${dim}>${bits.join(' ')}</li>`;
    }).join('');
    const reviews = film.watches.filter((w) => w.review).length;
    const summary = `${plural(film.count, 'diary entry', 'diary entries')}${reviews ? ` \u00b7 ${plural(reviews, 'review')}` : ''}`;
    return `<details class="rw-entries"><summary>${escapeHtml(summary)}</summary><ol>${items}</ol></details>`;
  }

  function filmRow(film, year) {
    const shown = year === 'lifetime' ? film.count : film.yearCount;
    const href = safeUrl(film.link);
    const title = escapeHtml(film.filmTitle);
    const first = film.watches[0].date;
    const last = film.watches[film.watches.length - 1].date;
    const meta = [];
    if (year !== 'lifetime') meta.push(`${plural(film.count, 'log')} lifetime`);
    meta.push(first === last ? monthYear(first) : `${monthYear(first)} \u2013 ${monthYear(last)}`);
    if (film.watches[0].rewatch) meta.push('seen before the diary');
    return `<li class="rw-film">
      <span class="rewatch-count">${shown}</span>
      <span class="rw-film-main">
        <span class="rw-film-title">${href ? `<a href="${escapeHtml(href)}" target="_blank" rel="noopener">${title}</a>` : title}
          <span class="rewatch-year">${escapeHtml(film.filmYear ?? '')}</span></span>
        <span class="rw-film-meta">${escapeHtml(meta.join(' \u00b7 '))}</span>
      </span>
      ${strip(film, year)}
      ${entries(film, year)}
    </li>`;
  }

  function axis() {
    // Each label starts at its year's Jan 1 (the mark's left edge is the
    // boundary), so the compressed slot's label has the slot to itself.
    const startYear = new Date(scale.start).getFullYear();
    const endYear = new Date(scale.end).getFullYear();
    const cutYear = scale.cut === null ? null : new Date(scale.cut).getFullYear();
    let marks = '';
    if (cutYear !== null) {
      marks += `<span class="rw-axis-mark rw-axis-pre" style="left:0" title="${startYear}–${cutYear - 1}, compressed">≤’${String(cutYear - 1).slice(2)}</span>`;
    }
    for (let y = cutYear === null ? startYear + 1 : cutYear; y <= endYear; y++) {
      const left = pos(new Date(y, 0, 1).getTime());
      marks += `<span class="rw-axis-mark" style="left:${left.toFixed(2)}%">’${String(y).slice(2)}</span>`;
    }
    return `<div class="rw-axis" aria-hidden="true"><span></span><span></span><span class="rw-strip rw-axis-strip${cutYear === null ? '' : ' has-break'}">${marks}</span></div>`;
  }

  // Says what the shaded slot on every strip means; the axis that labels it is
  // hidden on narrow screens.
  function breakNote() {
    if (scale.cut === null) return '';
    const cutYear = new Date(scale.cut).getFullYear();
    return ` The time axis starts in ${cutYear}; the few logs before that sit in the shaded slot at the left of each strip, not to scale.`;
  }

  function renderFilms(year) {
    const lifetime = year === 'lifetime';
    const films = lifetime ? data.films : filmsForYear(year);
    const countOf = (f) => (lifetime ? f.count : f.yearCount);
    $('rw-films-count').textContent = plural(films.length, 'film');
    $('rw-films-note').innerHTML = lifetime
      ? 'Every film with two or more diary rows, then the films logged once as a rewatch. Grouped by number of logs; ties go to the most recent watch. Each tick is one diary entry and links to it: <span class="rw-key first"></span> first in diary, <span class="rw-key rw"></span> rewatch. Open a film\u2019s entries for every date, rating and review.' + breakNote()
      : `Films with at least one rewatch logged in ${year}, grouped by that year's logs. Ticks and entries outside ${year} are dimmed: <span class="rw-key first"></span> first in diary, <span class="rw-key rw"></span> rewatch.${breakNote()}`;

    const groups = [];
    for (const f of films) {
      const n = countOf(f);
      if (!groups.length || groups[groups.length - 1].n !== n) groups.push({ n, films: [] });
      groups[groups.length - 1].films.push(f);
    }
    $('rw-films').innerHTML = axis() + groups.map((g) => {
      const label = lifetime && g.n === 1 ? 'Logged once, as a rewatch' : plural(g.n, 'log') + (lifetime ? '' : ` in ${year}`);
      return `<h3 class="rw-group">${escapeHtml(label)} <span class="section-count">${plural(g.films.length, 'film')}</span></h3>
        <ol class="rw-film-list">${g.films.map((f) => filmRow(f, year)).join('')}</ol>`;
    }).join('');
  }

  // ---- undiaried --------------------------------------------------------

  function renderUndiaried() {
    const list = data.undiaried;
    $('rw-undiaried-count').textContent = fmt(list.length);
    $('rw-undiaried-note').textContent = `${plural(list.length, 'film')} in watched.csv with no diary entry: mostly films I'd seen before my Letterboxd diary existed. With no dates, they can't be counted as rewatches, but most of them would be the next time I log one.`;
    $('rw-undiaried').innerHTML = list.map((f) => {
      const href = safeUrl(f.link);
      const name = escapeHtml(f.name);
      return `<li>${href ? `<a href="${escapeHtml(href)}" target="_blank" rel="noopener">${name}</a>` : name} <span class="rewatch-year">${escapeHtml(f.year ?? '')}</span></li>`;
    }).join('');
  }

  // ---- wiring -----------------------------------------------------------

  function apply(year) {
    $('rw-year').value = year;
    $('rw-scope').textContent = year === 'lifetime'
      ? `${data.dateRange.earliest.slice(0, 4)}–${data.dateRange.latest.slice(0, 4)}`
      : `${fmt(data.byYear[year].logs)} logs in ${year}`;
    renderCards(year);
    renderYears(year);
    renderFilms(year);
  }

  function setYear(year) {
    const hash = year === 'lifetime' ? '' : `#year=${year}`;
    if (window.location.hash !== hash) {
      history.replaceState(null, '', hash || window.location.pathname + window.location.search);
    }
    apply(year);
  }

  async function init() {
    try {
      const res = await fetch('data/rewatches.json', { cache: 'no-cache' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      data = await res.json();
    } catch (err) {
      $('rw-films').innerHTML = '<p class="rw-note">Couldn’t load rewatch data.</p>';
      console.error('rewatches.json', err);
      return;
    }
    scale = buildScale();

    const select = $('rw-year');
    select.innerHTML = '<option value="lifetime">Lifetime</option>'
      + Object.keys(data.byYear).reverse().map((y) => `<option value="${y}">${y}</option>`).join('');
    select.addEventListener('change', () => setYear(select.value));
    $('rw-years').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-year]');
      if (!btn) return;
      setYear(btn.dataset.year === select.value ? 'lifetime' : btn.dataset.year);
    });
    window.addEventListener('hashchange', () => apply(yearFromHash()));

    if (data.archiveExportDate) {
      $('rw-asof').textContent = `Export from ${formatShortDate(data.archiveExportDate, { month: 'short', day: 'numeric', year: 'numeric' })}, plus newer RSS logs.`;
    }
    renderDefinitions();
    renderUndiaried();
    apply(yearFromHash());
  }

  init();
})();
