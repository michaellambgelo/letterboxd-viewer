/* Letterboxd Stats Dashboard */

(function () {
  'use strict';

  // Shared with the rolodex page — see assets/js/util.js, loaded before this.
  const { escapeHtml, ratingToStars, formatShortDate, safeUrl } = window.LBV;

  const DATA_BASE = getDataBasePath();

  function getDataBasePath() {
    // When served from GitHub Pages, data is at the site root
    // When served locally, data is relative to index.html
    const path = window.location.pathname;
    if (path.includes('/letterboxd-viewer/')) {
      return '/letterboxd-viewer/data';
    }
    return 'data';
  }

  function formatLocalDate(d) {
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  async function loadStats() {
    try {
      const res = await fetch(`${DATA_BASE}/stats.json`, { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (err) {
      console.error('Failed to load stats:', err);
      return null;
    }
  }

  /* ------------------------------------------------------ live enrichment */
  // The rolodex Worker's GET /stats/live: the whole recent RSS feed (posters,
  // review text, like flags) plus the profile avatar, ~15min fresh vs the
  // 6-hour cron behind stats.json. Purely additive — stats.json stays
  // canonical and every live render degrades to the static version when the
  // Worker is unreachable.

  const LIVE_API = (function () {
    // Same ?api= override rule as rolodex.js: honored only on localhost, so a
    // crafted link can't point the deployed page at another JSON source.
    const isLocal = ['localhost', '127.0.0.1'].includes(window.location.hostname);
    const override = isLocal && new URLSearchParams(window.location.search).get('api');
    return (override || 'https://rolodex.michaellamb.dev').replace(/\/+$/, '');
  })();

  async function loadLive() {
    try {
      const res = await fetch(`${LIVE_API}/stats/live`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const live = await res.json();
      return Array.isArray(live.films) ? live : null;
    } catch (err) {
      console.warn('Live enrichment unavailable:', err);
      return null;
    }
  }

  // "+N since last update" is only meaningful against the lifetime numbers, so
  // the year-selector reports its scope here and the chip re-evaluates.
  const liveState = { delta: 0, isLifetime: true };

  function applyLiveDelta() {
    const el = document.getElementById('stat-total-delta');
    if (!el) return;
    const show = liveState.isLifetime && liveState.delta > 0;
    el.hidden = !show;
    if (show) el.textContent = `+${liveState.delta} since last update`;
  }

  // Live entries not yet in stats.json. recentActivity holds the 20 newest
  // pre-computed entries, so anything the cron hasn't seen is at or above its
  // newest date and missing from the (filmTitle, watchedDate) set — the same
  // composite key the Python pipeline dedupes on.
  function computeLiveDelta(films, stats) {
    const recent = stats.recentActivity || [];
    if (!recent.length) return 0;
    const seen = new Set(recent.map((e) => `${e.filmTitle}|${e.watchedDate}`));
    const floor = recent[0].watchedDate || '';
    return films.filter(
      (f) => f.watchedDate && f.watchedDate >= floor && !seen.has(`${f.title}|${f.watchedDate}`)
    ).length;
  }

  function renderLiveAvatar(live) {
    const img = document.getElementById('profile-avatar-img');
    const url = safeUrl(live.avatar);
    if (img && url) {
      img.src = url;
      img.alt = `${live.username} on Letterboxd`;
    }
  }

  function renderLiveBadge(live) {
    const badge = document.getElementById('activity-live-badge');
    if (!badge) return;
    let ago = '';
    if (live.fetchedAt) {
      const mins = Math.max(0, Math.round((Date.now() - new Date(live.fetchedAt).getTime()) / 60000));
      ago = mins < 1 ? 'just now' : mins < 60 ? `${mins}m ago` : `${Math.round(mins / 60)}h ago`;
    }
    badge.textContent = live.stale ? 'cached' : `live${ago ? ' · ' + ago : ''}`;
    badge.classList.toggle('stale', Boolean(live.stale));
    badge.hidden = false;
  }

  // Date strings compare as strings — YYYY-MM-DD never becomes a Date here.
  function renderLiveCounts(films) {
    const el = document.getElementById('live-counts');
    if (!el) return;
    const today = new Date();
    const weekAgo = new Date(today);
    weekAgo.setDate(today.getDate() - 6);
    const weekFloor = formatLocalDate(weekAgo);
    const monthPrefix = formatLocalDate(today).slice(0, 7);
    let week = 0;
    let month = 0;
    for (const f of films) {
      if (!f.watchedDate) continue;
      if (f.watchedDate >= weekFloor) week++;
      if (f.watchedDate.startsWith(monthPrefix)) month++;
    }
    el.textContent = `${week} in the past 7 days · ${month} this month`;
    el.hidden = false;
  }

  // Same rows as renderActivity, but from the live feed: fresher, and with the
  // poster art the RSS description carries.
  function renderLiveActivity(films) {
    const list = document.getElementById('activity-list');
    if (!list) return;

    list.innerHTML = films.slice(0, 20).map((film) => {
      const poster = safeUrl(film.poster);
      const link = safeUrl(film.link);
      const stars = film.rating ? ratingToStars(film.rating) : '';
      const rewatch = film.rewatch ? '<span class="activity-rewatch">rewatched</span>' : '';
      const like = film.liked ? ' <span class="activity-like" title="Liked">♥</span>' : '';

      return `
        <li class="activity-item has-poster">
          <span class="activity-date">${formatShortDate(film.watchedDate)}</span>
          ${poster
            ? `<img class="activity-poster" src="${escapeHtml(poster)}" alt="" loading="lazy" />`
            : '<span class="activity-poster"></span>'}
          <span class="activity-film">
            ${link
              ? `<a href="${escapeHtml(link)}" target="_blank" rel="noopener">${escapeHtml(film.title)}</a>`
              : escapeHtml(film.title)}
            ${film.year ? `<span class="activity-year">(${film.year})</span>` : ''}
            ${rewatch}
          </span>
          <span class="activity-rating">${stars}${like}</span>
        </li>
      `;
    }).join('');
  }

  function renderLiveReviews(films) {
    const section = document.getElementById('reviews-section');
    const list = document.getElementById('reviews-list');
    if (!section || !list) return;

    const reviews = films.filter((f) => f.review).slice(0, 4);
    if (!reviews.length) return;

    list.innerHTML = reviews.map((film) => {
      const poster = safeUrl(film.poster);
      const link = safeUrl(film.link);
      const stars = film.rating ? ratingToStars(film.rating) : '';
      const like = film.liked ? ' <span class="activity-like" title="Liked">♥</span>' : '';
      const title = link
        ? `<a href="${escapeHtml(link)}" target="_blank" rel="noopener">${escapeHtml(film.title)}</a>`
        : escapeHtml(film.title);

      return `
        <li class="review-item">
          ${poster ? `<img class="review-poster" src="${escapeHtml(poster)}" alt="" loading="lazy" />` : ''}
          <div class="review-body">
            <div class="review-heading">
              ${title}
              ${film.year ? `<span class="activity-year">(${film.year})</span>` : ''}
              <span class="review-rating">${stars}${like}</span>
            </div>
            <div class="review-date">${formatShortDate(film.watchedDate, { month: 'short', day: 'numeric', year: 'numeric' })}${film.rewatch ? ' · rewatch' : ''}</div>
            <p class="review-text">${escapeHtml(film.review)}</p>
            ${link ? `<a class="review-more" href="${escapeHtml(link)}" target="_blank" rel="noopener">Read on Letterboxd</a>` : ''}
          </div>
        </li>
      `;
    }).join('');
    section.removeAttribute('hidden');
  }

  function applyLive(live, stats) {
    if (!live) return;
    renderLiveAvatar(live);
    if (!live.films.length) return;
    renderLiveActivity(live.films);
    renderLiveReviews(live.films);
    renderLiveCounts(live.films);
    renderLiveBadge(live);
    liveState.delta = computeLiveDelta(live.films, stats);
    applyLiveDelta();
  }

  // The static half of the header — stats.json's `profile` block, rendered
  // whether or not the Worker responds.
  function renderProfile(profile) {
    if (!profile) return;
    if (profile.givenName) setText('profile-name', profile.givenName);
    const meta = document.getElementById('profile-meta');
    if (!meta) return;
    const parts = [];
    if (profile.location) parts.push(profile.location);
    if (profile.dateJoined) parts.push(`on Letterboxd since ${String(profile.dateJoined).slice(0, 4)}`);
    if (parts.length) {
      meta.textContent = parts.join(' · ');
      meta.hidden = false;
    }
  }

  /* --------------------------------------------------------- static render */

  function renderStatCards(stats) {
    setText('stat-total', stats.totalWatched);
    setText('stat-unique', stats.uniqueFilms);
    setText('stat-rewatches', stats.totalRewatches);
    setText('stat-avg-rating', (stats.averageRating || 0).toFixed(1));
  }

  function setText(id, value) {
    const el = document.getElementById(id);
    if (el) el.textContent = value;
  }

  // Heatmap tooltip
  //
  // One tooltip for the whole grid, appended to <body> and positioned with
  // `position: fixed`. A per-cell absolutely-positioned tooltip gets clipped by
  // .heatmap-wrapper (overflow-x: auto clips both axes), so cells near the
  // left/right edge showed a cut-off label. Living outside the wrapper, this
  // one is clamped to the viewport instead.
  let heatmapTip = null;

  function hideHeatmapTooltip() {
    if (heatmapTip) heatmapTip.classList.remove('is-visible');
  }

  function showHeatmapTooltip(cell) {
    const MARGIN = 8;
    const GAP = 6;
    heatmapTip.textContent = cell.dataset.tip;
    heatmapTip.classList.add('is-visible');

    const cellRect = cell.getBoundingClientRect();
    const tipRect = heatmapTip.getBoundingClientRect();
    const viewportWidth = document.documentElement.clientWidth;

    let left = cellRect.left + cellRect.width / 2 - tipRect.width / 2;
    left = Math.max(MARGIN, Math.min(left, viewportWidth - tipRect.width - MARGIN));

    let top = cellRect.top - tipRect.height - GAP;
    if (top < MARGIN) top = cellRect.bottom + GAP; // no room above: flip below

    heatmapTip.style.left = `${Math.round(left)}px`;
    heatmapTip.style.top = `${Math.round(top)}px`;
  }

  // Bound once on #heatmap-body — renderHeatmap re-runs on every year switch.
  function bindHeatmapTooltip(container) {
    if (heatmapTip) return;
    heatmapTip = document.createElement('div');
    heatmapTip.className = 'heatmap-tooltip';
    heatmapTip.setAttribute('role', 'tooltip');
    document.body.appendChild(heatmapTip);

    container.addEventListener('mouseover', (e) => {
      const cell = e.target.closest('.heatmap-cell[data-tip]');
      if (cell) showHeatmapTooltip(cell);
      else hideHeatmapTooltip();
    });
    container.addEventListener('mouseleave', hideHeatmapTooltip);
    // A fixed tooltip doesn't follow its cell, so drop it when anything scrolls
    // (capture: scroll doesn't bubble, and the wrapper scrolls on narrow screens).
    window.addEventListener('scroll', hideHeatmapTooltip, { capture: true, passive: true });
    window.addEventListener('resize', hideHeatmapTooltip);
  }

  // Heatmap
  //
  // One grid of week columns (Sunday first). A selected year draws that
  // calendar year. Lifetime draws one continuous strip from the first
  // non-sparse year to today: it opens scrolled to the right-hand end, so the
  // last 52 weeks are in view at the same size as a year, and earlier history
  // is a scroll to the left.

  // Years with fewer logs than this are left off the Lifetime strip and
  // counted in its caption instead. Same threshold the Rewatches page uses.
  const SPARSE_YEAR_LOGS = 50;
  // The colour scale's top step: this many films or more share one colour.
  // Keep in step with the legend in index.html and the data-count rules in CSS.
  const HEATMAP_TOP_STEP = 4;
  // Week columns that fit the visible width (a calendar year needs 53).
  const HEATMAP_VISIBLE_WEEKS = 53;
  const WEEKDAY_LABELS = ['', 'Mon', '', 'Wed', '', 'Fri', ''];

  function make(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  // `first`..`last` are YYYY-MM-DD strings (compared as strings). The grid is
  // squared off to whole weeks; the padding days outside the range are blank,
  // not "no films": nothing was measured there. With `yearMarks`, each January
  // is labelled with its year instead of "Jan".
  function buildGrid(first, last, counts, yearMarks) {
    const grid = make('div', 'heatmap-grid');
    const day = new Date(first + 'T00:00:00');
    day.setDate(day.getDate() - day.getDay());
    const end = new Date(last + 'T00:00:00');
    end.setDate(end.getDate() + (6 - end.getDay()));

    const months = [];
    let column = null;
    let weeks = 0;
    while (day <= end) {
      if (day.getDay() === 0) {
        column = make('div', 'heatmap-column');
        grid.appendChild(column);
        weeks++;
      }
      const cell = make('div', 'heatmap-cell');
      const dateStr = formatLocalDate(day);
      if (dateStr < first || dateStr > last) {
        cell.classList.add('is-blank');
      } else {
        if (day.getDate() === 1) {
          const isYear = yearMarks && day.getMonth() === 0;
          months.push({
            weekIndex: weeks - 1,
            isYear,
            label: isYear ? String(day.getFullYear()) : day.toLocaleDateString('en-US', { month: 'short' }),
          });
        }
        const count = counts[dateStr] || 0;
        if (count > 0) cell.dataset.count = Math.min(count, HEATMAP_TOP_STEP);
        const dateLabel = day.toLocaleDateString('en-US', {
          month: 'short', day: 'numeric', year: 'numeric',
        });
        // Read by the shared tooltip (see bindHeatmapTooltip).
        cell.dataset.tip = count > 0
          ? `${count} film${count > 1 ? 's' : ''} on ${dateLabel}`
          : `No films on ${dateLabel}`;
      }
      column.appendChild(cell);
      day.setDate(day.getDate() + 1);
    }
    return { grid, weeks, months };
  }

  // options: { scope: 'year', year, lastDay }
  //       or { scope: 'lifetime', firstYear, omitted, lastDay }
  // Days after `lastDay` (today) are never drawn.
  function renderHeatmap(heatmapData, options) {
    const body = document.getElementById('heatmap-body');
    const monthLabels = document.getElementById('heatmap-months');
    const note = document.getElementById('heatmap-note');
    if (!body) return;
    bindHeatmapTooltip(body);
    hideHeatmapTooltip();

    const counts = {};
    for (const d of heatmapData) counts[d.date] = d.count;

    const lifetime = options.scope !== 'year';
    const first = `${lifetime ? options.firstYear : options.year}-01-01`;
    const yearEnd = `${options.year}-12-31`;
    const last = lifetime || yearEnd > options.lastDay ? options.lastDay : yearEnd;
    const built = buildGrid(first, last, counts, lifetime);

    const row = make('div', 'heatmap-container');
    const labels = make('div', 'heatmap-labels');
    for (const label of WEEKDAY_LABELS) labels.appendChild(make('div', 'heatmap-label', label));
    row.appendChild(labels);
    row.appendChild(built.grid);
    body.replaceChildren(row);

    if (monthLabels) {
      monthLabels.innerHTML = '';
      for (const mp of built.months) {
        const span = make('span', `heatmap-month-label${mp.isYear ? ' is-year' : ''}`, mp.label);
        span.style.gridColumn = mp.weekIndex + 1;
        monthLabels.appendChild(span);
      }
    }

    // .heatmap-wrapper scrolls; .heatmap-track inside it is `--heatmap-span`
    // times as wide, so HEATMAP_VISIBLE_WEEKS columns fill the visible width
    // whether the grid holds one year or seven.
    const wrapper = body.closest('.heatmap-wrapper');
    if (wrapper) {
      wrapper.style.setProperty('--heatmap-weeks', built.weeks);
      wrapper.style.setProperty('--heatmap-span', Math.max(1, built.weeks / HEATMAP_VISIBLE_WEEKS));
      // Lifetime opens on the most recent weeks. Deferred a frame: on first
      // load the dashboard is still `hidden` here and has no width to scroll.
      requestAnimationFrame(() => { wrapper.scrollLeft = lifetime ? wrapper.scrollWidth : 0; });
    }

    if (note) {
      const parts = [];
      if (lifetime && built.weeks > HEATMAP_VISIBLE_WEEKS) {
        parts.push(`Opens on the most recent weeks. Scroll left for earlier, back to ${options.firstYear}.`);
        const omitted = options.omitted;
        if (omitted && omitted.logs > 0) {
          const when = omitted.first === omitted.last ? omitted.first : `${omitted.first}–${omitted.last}`;
          parts.push(`${omitted.logs} log${omitted.logs === 1 ? '' : 's'} from ${when} not drawn.`);
        }
      }
      note.textContent = parts.join(' ');
      note.hidden = !parts.length;
    }
  }

  // Charts
  const chartInstances = {};

  function renderRatingChart(ratingDistribution) {
    const ctx = document.getElementById('ratingsChart');
    if (!ctx || typeof Chart === 'undefined') return;

    const labels = ['0.5', '1', '1.5', '2', '2.5', '3', '3.5', '4', '4.5', '5'];
    const data = labels.map(l => {
      const key = l.includes('.') ? l : l + '.0';
      return ratingDistribution[key] || 0;
    });

    if (chartInstances.ratings) chartInstances.ratings.destroy();
    chartInstances.ratings = new Chart(ctx, {
      type: 'bar',
      data: {
        labels: labels.map(l => l.length === 1 ? l + '.0' : l),
        datasets: [{
          data,
          backgroundColor: '#00c030',
          borderRadius: 3,
          borderSkipped: false,
        }],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { display: false } },
        scales: {
          x: {
            grid: { display: false },
            ticks: { color: '#667788', font: { size: 11 } },
          },
          y: {
            grid: { color: '#2c3440' },
            ticks: { color: '#667788', font: { size: 11 }, stepSize: 10 },
          },
        },
      },
    });
  }

  function renderDecadeChart(filmYearDistribution) {
    const ctx = document.getElementById('decadesChart');
    if (!ctx || typeof Chart === 'undefined') return;

    const labels = Object.keys(filmYearDistribution);
    const data = Object.values(filmYearDistribution);

    if (chartInstances.decades) chartInstances.decades.destroy();
    chartInstances.decades = new Chart(ctx, {
      type: 'bar',
      data: {
        labels,
        datasets: [{
          data,
          backgroundColor: '#40bcf4',
          borderRadius: 3,
          borderSkipped: false,
        }],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        indexAxis: 'y',
        plugins: { legend: { display: false } },
        scales: {
          x: {
            grid: { color: '#2c3440' },
            ticks: { color: '#667788', font: { size: 11 } },
          },
          y: {
            grid: { display: false },
            ticks: { color: '#667788', font: { size: 11 } },
          },
        },
      },
    });
  }

  // Most Rewatched
  function renderRewatched(mostRewatched) {
    const list = document.getElementById('rewatch-list');
    if (!list || !mostRewatched.length) {
      if (list) list.innerHTML = '<li class="rewatch-item" style="color:var(--text-muted)">No rewatches yet</li>';
      return;
    }

    list.innerHTML = mostRewatched.map(film => `
      <li class="rewatch-item">
        <span class="rewatch-count">${film.count}x</span>
        <span>
          <span class="rewatch-title">${escapeHtml(film.filmTitle)}</span>
          ${film.filmYear ? `<span class="rewatch-year">(${film.filmYear})</span>` : ''}
        </span>
      </li>
    `).join('');
  }

  // Activity Feed
  function renderActivity(recentActivity) {
    const list = document.getElementById('activity-list');
    if (!list) return;

    list.innerHTML = recentActivity.map(entry => {
      const date = entry.watchedDate
        ? new Date(entry.watchedDate + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
        : '';
      const stars = entry.memberRating ? ratingToStars(entry.memberRating) : '';
      const rewatch = entry.rewatch ? '<span class="activity-rewatch">rewatched</span>' : '';

      return `
        <li class="activity-item">
          <span class="activity-date">${date}</span>
          <span class="activity-film">
            ${entry.link
              ? `<a href="${escapeHtml(entry.link)}" target="_blank" rel="noopener">${escapeHtml(entry.filmTitle || '')}</a>`
              : escapeHtml(entry.filmTitle || '')}
            ${entry.filmYear ? `<span class="activity-year">(${entry.filmYear})</span>` : ''}
            ${rewatch}
          </span>
          <span class="activity-rating">${stars}</span>
        </li>
      `;
    }).join('');
  }

  // Highest Rated
  function renderHighestRated(highestRated) {
    const grid = document.getElementById('five-star-grid');
    if (!grid) return;

    // Deduplicate by tmdbId, keeping the first (most recent) entry
    const seen = new Set();
    const unique = [];
    for (const film of highestRated) {
      const key = film.tmdbId || film.filmTitle;
      if (!seen.has(key)) {
        seen.add(key);
        unique.push(film);
      }
    }

    const items = unique.slice(0, 20);
    grid.innerHTML = items.map(film => `
      <div class="five-star-item">
        ${film.link
          ? `<a href="${escapeHtml(film.link)}" target="_blank" rel="noopener">${escapeHtml(film.filmTitle || '')}</a>`
          : escapeHtml(film.filmTitle || '')}
        ${film.filmYear ? `<span class="five-star-year"> (${film.filmYear})</span>` : ''}
        <div class="five-star-stars">${ratingToStars(5.0)}</div>
      </div>
    `).join('');
  }

  // Contact form + toast live in guestbook.js, shared with the rolodex page.

  // Per-year switching: re-render cards/heatmap/charts/rewatched/highest from a slice
  function renderTimeSlice(slice, options) {
    renderStatCards(slice);
    renderHeatmap(slice.heatmapData || [], options);
    renderRatingChart(slice.ratingDistribution || {});
    renderDecadeChart(slice.filmYearDistribution || {});
    renderRewatched(slice.mostRewatched || []);
    renderHighestRated(slice.highestRated || []);
  }

  function initYearSelector(stats) {
    const select = document.getElementById('year-select');
    const rail = document.getElementById('scope-rail-list');
    const summary = document.getElementById('year-summary');
    if (!select && !rail) return;

    const years = Object.keys(stats.byYear || {}).sort().reverse();
    const values = ['lifetime', ...years];
    const labelFor = v => v === 'lifetime' ? 'Lifetime' : v;

    // Heatmap inputs that don't change with the selection. The grid runs to
    // today even when the cron is behind (empty cells, not a truncated grid)
    // and never past it. Date strings compare as strings.
    const today = formatLocalDate(new Date());
    const dataLatest = (stats.dateRange && stats.dateRange.latest) || '';
    const lastDay = dataLatest > today ? dataLatest : today;
    const isDense = y => (stats.byYear[y].totalWatched || 0) >= SPARSE_YEAR_LOGS;
    // The Lifetime strip starts at the first non-sparse year; anything logged
    // before it is counted in the caption instead of stretching the strip.
    const ascending = years.slice().sort();
    const firstYear = ascending.find(isDense) || ascending[0];
    const sparseYears = ascending.filter(y => y < firstYear);
    const omitted = {
      logs: sparseYears.reduce((sum, y) => sum + (stats.byYear[y].totalWatched || 0), 0),
      first: sparseYears[0],
      last: sparseYears[sparseYears.length - 1],
    };

    if (select) {
      select.innerHTML = values.map(v => `<option value="${v}">${labelFor(v)}</option>`).join('');
    }
    if (rail) {
      rail.innerHTML = values.map(v =>
        `<li><button type="button" data-value="${v}">${labelFor(v)}</button></li>`
      ).join('');
    }

    function activate(value) {
      const isLifetime = value === 'lifetime';
      const slice = isLifetime ? stats : stats.byYear[value];
      const options = isLifetime
        ? { scope: 'lifetime', firstYear, omitted, lastDay }
        : { scope: 'year', year: Number(value), lastDay };
      renderTimeSlice(slice, options);
      if (summary) {
        summary.textContent = isLifetime
          ? `${stats.dateRange.earliest} – ${stats.dateRange.latest}`
          : `${slice.totalWatched} films logged in ${value}`;
      }
      if (select && select.value !== value) select.value = value;
      if (rail) {
        rail.querySelectorAll('button').forEach(btn => {
          btn.classList.toggle('active', btn.dataset.value === value);
        });
      }
      liveState.isLifetime = isLifetime;
      applyLiveDelta();
    }

    if (select) select.addEventListener('change', e => activate(e.target.value));
    if (rail) {
      rail.addEventListener('click', e => {
        const btn = e.target.closest('button[data-value]');
        if (btn) activate(btn.dataset.value);
      });
    }
    activate('lifetime');
  }

  function renderFavorites(favorites) {
    const section = document.getElementById('favorites-strip');
    const list = document.getElementById('favorites-list');
    if (!section || !list || !favorites?.length) return;
    list.innerHTML = favorites.map(f => `
      <a class="favorite-item" href="${escapeHtml(f.link)}" target="_blank" rel="noopener">
        <span class="favorite-name">${escapeHtml(f.name || 'Untitled')}</span>
        ${f.year ? `<span class="favorite-year">(${f.year})</span>` : ''}
      </a>
    `).join('');
    section.removeAttribute('hidden');
  }

  function renderTagCloud(tags) {
    const section = document.getElementById('tag-cloud-section');
    const cloud = document.getElementById('tag-cloud');
    if (!section || !cloud) return;
    const entries = Object.entries(tags || {});
    if (!entries.length) return;
    const max = Math.max(...entries.map(([, n]) => n));
    cloud.innerHTML = entries.map(([tag, count]) => {
      const weight = 0.75 + (count / max) * 1.5; // 0.75rem .. 2.25rem
      return `<span class="tag-cloud-item" style="font-size:${weight.toFixed(2)}rem" title="${count} entries">${escapeHtml(tag)}</span>`;
    }).join(' ');
    section.removeAttribute('hidden');
  }

  function renderWatchlist(watchlist) {
    const section = document.getElementById('watchlist-section');
    const meta = document.getElementById('watchlist-meta');
    const recent = document.getElementById('watchlist-recent');
    if (!section || !watchlist) return;
    setText('watchlist-count', watchlist.count ?? '--');
    if (meta) {
      const asOf = watchlist.snapshotDate ? ` As of ${watchlist.snapshotDate}.` : '';
      meta.textContent = watchlist.count
        ? `Oldest entry added ${watchlist.oldestAdded}.${asOf}`
        : `Watchlist is empty.${asOf}`;
    }
    if (recent && watchlist.recentlyAdded?.length) {
      recent.innerHTML = watchlist.recentlyAdded.map(item => `
        <li class="activity-item">
          <span class="activity-date">${escapeHtml(item.addedDate || '')}</span>
          <span class="activity-film">
            ${item.link
              ? `<a href="${escapeHtml(item.link)}" target="_blank" rel="noopener">${escapeHtml(item.name || '')}</a>`
              : escapeHtml(item.name || '')}
            ${item.year ? `<span class="activity-year">(${item.year})</span>` : ''}
          </span>
        </li>
      `).join('');
    }
    section.removeAttribute('hidden');
  }

  // Films the user logged that Letterboxd has since removed (no live page to link to)
  function renderOrphaned(orphanedFilms) {
    const section = document.getElementById('orphaned-section');
    const list = document.getElementById('orphaned-list');
    if (!section || !list || !orphanedFilms?.length) return;

    list.innerHTML = orphanedFilms.map(film => {
      const date = film.watchedDate
        ? new Date(film.watchedDate + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
        : '';
      const stars = film.memberRating ? ratingToStars(film.memberRating) : '';
      const rewatched = film.logCount > 1 ? `<span class="activity-rewatch">logged ${film.logCount}×</span>` : '';

      return `
        <li class="activity-item">
          <span class="activity-date">${date}</span>
          <span class="activity-film">
            ${escapeHtml(film.filmTitle || '')}
            ${film.filmYear ? `<span class="activity-year">(${film.filmYear})</span>` : ''}
            ${rewatched}
          </span>
          <span class="activity-rating">${stars}</span>
        </li>
      `;
    }).join('');

    section.removeAttribute('hidden');
  }

  // Init
  async function init() {
    const livePromise = loadLive(); // in flight while the static render happens
    const stats = await loadStats();
    if (!stats) {
      document.getElementById('loading')?.remove();
      return;
    }

    if (stats.archiveExportDate) setText('export-date', stats.archiveExportDate);

    renderProfile(stats.profile);

    // Lifetime / per-year switching block
    initYearSelector(stats);

    // Sections that aren't year-scoped
    renderActivity(stats.recentActivity);
    renderFavorites(stats.favoriteFilms);
    renderTagCloud(stats.tagCloud);
    renderWatchlist(stats.watchlist);
    renderOrphaned(stats.orphanedFilms);

    document.getElementById('loading')?.remove();
    document.getElementById('dashboard')?.removeAttribute('hidden');

    // Layer the live data over the fully-rendered static page — a slow or
    // failed Worker call never blocks or breaks the dashboard.
    applyLive(await livePromise, stats);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
