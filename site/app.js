import * as maplibregl from 'https://unpkg.com/maplibre-gl@6.20.0/dist/maplibre-gl.mjs';

// Everything about the trip lives in data/trip.json (edit it, then rerun
// tools/build_routes.py). This file only draws what that data says.

const BASEMAP = 'https://tiles.openfreemap.org/styles/positron';
const STORE_KEY = 'roadtrip-v2';
const LEG_VAR = { south: '--south', stay: '--stay', north: '--north', alt: '--alt' };
const LEG_NAME = { south: 'Heading south', stay: 'Staying put', north: 'Heading north' };
const FRACTIONS = { 0.25: '¼', 0.5: '½', 0.75: '¾' };

const ICON = {
  bed: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M3 6a1 1 0 0 1 2 0v7h6V9a1 1 0 0 1 1-1h6a4 4 0 0 1 4 4v7a1 1 0 0 1-2 0v-2H5v2a1 1 0 0 1-2 0V6Zm4.5 1.5a2.5 2.5 0 1 1 0 5 2.5 2.5 0 0 1 0-5Z"/></svg>',
  home: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 3 2 11.5h3V21h5.5v-6h3v6H19v-9.5h3L12 3Z"/></svg>',
  warn: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.5 1.5 21h21L12 2.5Z" fill="currentColor" stroke="#fff" stroke-width="1.5" stroke-linejoin="round"/><path d="M12 9v5.5" stroke="#fff" stroke-width="2.4" stroke-linecap="round"/><circle cx="12" cy="17.6" r="1.4" fill="#fff"/></svg>',
  flag: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M5 2a1 1 0 0 1 1 1v1h12l-2.5 4.5L18 13H6v8a1 1 0 0 1-2 0V3a1 1 0 0 1 1-1Z"/></svg>',
  car: '<svg viewBox="0 0 34 34" aria-hidden="true"><circle cx="17" cy="17" r="16" fill="#fff"/><path d="M17 5 26 27 17 22 8 27Z" fill="currentColor"/></svg>',
};

const $ = (sel, root = document) => root.querySelector(sel);
const esc = (v) => String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');

// ---------- small formatting helpers ----------

const parseDate = (iso) => { const [y, m, d] = iso.split('-').map(Number); return new Date(y, m - 1, d); };
const fmtDate = (iso, opts = { weekday: 'short', month: 'short', day: 'numeric' }) => parseDate(iso).toLocaleDateString('en-US', opts).replace(',', '');
const fmtNum = (n) => Math.round(n).toLocaleString('en-US');
function fmtHours(h) {
  const whole = Math.floor(h);
  const frac = FRACTIONS[Math.round((h - whole) * 4) / 4] ?? '';
  return `${whole || (frac ? '' : '0')}${frac} h`;
}
const gmapsPoint = ([lon, lat]) => `${lat},${lon}`;

function haversineMiles([lon1, lat1], [lon2, lat2]) {
  const r = Math.PI / 180;
  const a = Math.sin(((lat2 - lat1) * r) / 2) ** 2 + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(((lon2 - lon1) * r) / 2) ** 2;
  return 3958.8 * 2 * Math.asin(Math.sqrt(a));
}
function bearing([lon1, lat1], [lon2, lat2]) {
  const r = Math.PI / 180;
  const y = Math.sin((lon2 - lon1) * r) * Math.cos(lat2 * r);
  const x = Math.cos(lat1 * r) * Math.sin(lat2 * r) - Math.sin(lat1 * r) * Math.cos(lat2 * r) * Math.cos((lon2 - lon1) * r);
  return (Math.atan2(y, x) / r + 360) % 360;
}
function circlePolygon([lon, lat], km, steps = 64) {
  const ring = [];
  for (let i = 0; i <= steps; i++) {
    const t = (i / steps) * 2 * Math.PI;
    ring.push([lon + (km / (111.32 * Math.cos((lat * Math.PI) / 180))) * Math.cos(t), lat + (km / 110.57) * Math.sin(t)]);
  }
  return ring;
}
function boundsOf(coords) {
  const b = new maplibregl.LngLatBounds(coords[0], coords[0]);
  coords.forEach((c) => b.extend(c));
  return b;
}
// Resolves a CSS custom property to an rgb() string the map can use.
function cssColor(name) {
  const probe = document.createElement('i');
  probe.style.color = `var(${name})`;
  document.body.append(probe);
  const c = getComputedStyle(probe).color;
  probe.remove();
  return c;
}

const store = {
  read() { try { return JSON.parse(localStorage.getItem(STORE_KEY)) ?? {}; } catch { return {}; } },
  write(v) { try { localStorage.setItem(STORE_KEY, JSON.stringify(v)); } catch { /* storage unavailable: ticks just won't persist */ } },
};

// ---------- load data ----------

// The deploy workflow replaces "dev" in index.html with the commit, so each
// release gets fresh URLs instead of whatever a browser cached before.
const VERSION = new URL(import.meta.url).searchParams.get('v') ?? 'dev';

async function loadData() {
  const get = async (url) => {
    const res = await fetch(`${url}?v=${VERSION}`, { cache: 'no-cache' });
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
    return res.json();
  };
  return Promise.all([get('data/trip.json'), get('data/routes.geojson')]);
}

let trip, routes;
try {
  [trip, routes] = await loadData();
} catch (err) {
  $('#title').textContent = 'Could not load the trip';
  $('#body').innerHTML = `<div class="error"><p>${esc(err.message)}</p><p class="section-note">Serve this folder over HTTP, for example <code>python3 -m http.server -d site 8000</code>, then open <code>http://localhost:8000</code>.</p></div>`;
  throw err;
}

// ---------- derived model ----------

const places = trip.places;
const days = trip.days;
const dayById = new Map(days.map((d) => [d.id, d]));
const routeById = new Map(routes.features.map((f) => [f.properties.id, f]));
const hotelNights = trip.hotels.flatMap((h) => h.nights.map((n, i) => ({ ...n, hotel: h, nightNo: i + 1 })));
const nightByDate = new Map(hotelNights.map((n) => [n.date, n]));
const altById = new Map((trip.alternatives ?? []).map((a) => [a.id, a]));

// Miles and hours come from trip.json when given, else from the routed line
// (rounded to 5 miles) at the trip's average speed. Stay-put days have no line.
for (const d of days) {
  const routed = routeById.get(d.id)?.properties.routedMiles;
  d.miles ??= routed ? Math.round(routed / 5) * 5 : 0;
  d.hours ??= d.miles / (trip.avgMph ?? 60);
}
const drives = (d) => d.miles > 0;
const tripMiles = days.reduce((s, d) => s + d.miles, 0);
const tripHours = days.reduce((s, d) => s + d.hours, 0);
const maxMiles = Math.max(...days.map((d) => d.miles));

for (const f of routes.features) {
  f.properties.leg = f.properties.kind === 'day' ? dayById.get(f.properties.id).leg : 'alt';
}
// Cumulative distance along each day's line, for the playback car.
const playLegs = days.filter((d) => routeById.has(d.id)).map((d) => {
  const coords = routeById.get(d.id).geometry.coordinates;
  const cum = [0];
  for (let i = 1; i < coords.length; i++) cum.push(cum[i - 1] + haversineMiles(coords[i - 1], coords[i]));
  return { day: d, coords, cum, length: cum.at(-1) };
});

const saved = store.read();
const state = {
  view: 'overview',
  alts: new Set(saved.alts ?? []),
  ticks: new Set(saved.ticks ?? []),
};
const persist = () => store.write({ alts: [...state.alts], ticks: [...state.ticks] });

const legVar = (leg) => `var(${LEG_VAR[leg]})`;
const sleepLabel = (d) => nightByDate.get(d.date)?.hotel.city ?? d.sleep ?? 'Home';

// ---------- panel: header ----------

function renderHeader() {
  document.title = trip.title;
  $('#title').textContent = trip.title;
  $('#summary').textContent = trip.summary;

  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const start = parseDate(days[0].date);
  const end = parseDate(days.at(-1).date);
  const toGo = Math.round((start - today) / 864e5);
  $('#countdown').textContent =
    toGo > 1 ? `Leaves ${fmtDate(days[0].date, { weekday: 'long' })}, in ${toGo} days`
    : toGo === 1 ? 'Leaves tomorrow'
    : today <= end ? `On the road: day ${Math.round((today - start) / 864e5) + 1} of ${days.length}`
    : 'Trip complete';

  const stats = [
    [fmtNum(Math.round(tripMiles / 50) * 50), 'miles, about'],
    [Math.round(tripHours) + ' h', 'of driving'],
    [hotelNights.length, 'hotel nights'],
    [trip.travelers, 'travelers'],
  ];
  $('#stats').innerHTML = stats.map(([v, l]) => `<div><dt>${esc(l)}</dt><dd>${esc(v)}</dd></div>`).join('');

  $('#strip').innerHTML =
    days.map((d) => {
      const dt = parseDate(d.date);
      return `<button type="button" data-day="${esc(d.id)}" style="--c:${legVar(d.leg)}" aria-label="${esc(fmtDate(d.date))}: ${esc(d.drive)}${drives(d) ? `, ${d.miles} miles` : ''}">
        <span class="mi">${drives(d) ? d.miles : 'stay'}</span>
        <span class="bar" style="height:${Math.round(6 + (d.miles / maxMiles) * 50)}px"></span>
        <span>${esc(dt.toLocaleDateString('en-US', { weekday: 'short' }))}<br><b>${dt.getDate()}</b></span>
      </button>`;
    }).join('');
}

// ---------- panel: overview ----------

function renderOverview() {
  const legs = [...new Set(days.map((d) => d.leg))];
  const loop = `
    <h3>The route</h3>
    <p class="section-note">${legs.map((l) => `<span class="dot" style="--c:${legVar(l)}"></span>${esc(LEG_NAME[l])}`).join(' &nbsp; ')}</p>
    <ul class="days">${days.map((d) => `
      <li><button type="button" data-day="${esc(d.id)}" style="--c:${legVar(d.leg)}">
        <span class="dt">${esc(fmtDate(d.date, { weekday: 'short' }))}<br>${esc(fmtDate(d.date, { month: 'short', day: 'numeric' }))}</span>
        <span class="drv"><span class="dot"></span>${esc(d.drive)}</span>
        <span class="num">${drives(d) ? `${d.miles} mi <i class="sep">·</i> ${fmtHours(d.hours)}` : 'No long drive'}</span>
        <span class="sl">Sleep in ${esc(sleepLabel(d))}</span>
      </button></li>`).join('')}
    </ul>
    <p class="section-note">${esc(trip.caveats[0])}</p>`;

  const hotels = `
    <h3>Hotels</h3>
    <ul class="hotels">${hotelNights.map((n) => `
      <li>
        <div class="row1">
          <span class="nm"><button type="button" data-place="${esc(n.hotel.place)}">${esc(places[n.hotel.place].name)}</button>${n.hotel.unbooked ? '<span class="badge">To book</span>' : ''}</span>
        </div>
        <span class="meta">${esc(fmtDate(n.date))} <i class="sep">·</i> ${esc(n.hotel.city)}</span>
      </li>`).join('')}
    </ul>`;

  const decide = `
    <h3>Still to decide</h3>
    <ul class="decide">${trip.decisions.map((q) => {
      const alt = q.alternative && altById.get(q.alternative);
      return `<li>
        <input type="checkbox" id="tick-${esc(q.id)}" data-tick="${esc(q.id)}" ${state.ticks.has(q.id) ? 'checked' : ''}>
        <label for="tick-${esc(q.id)}">${esc(q.text)}</label>
        ${alt ? `<button type="button" class="toggle" data-alt="${esc(alt.id)}" aria-pressed="${state.alts.has(alt.id)}">${state.alts.has(alt.id) ? 'Hide' : 'Show'} on map</button>` : ''}
      </li>`;
    }).join('')}
    </ul>`;

  const advice = `<div class="advice">${trip.advice.map((a) => `<p><b>${esc(a.title)}</b> ${esc(a.text)}</p>`).join('')}</div>`;

  $('#body').innerHTML = loop + hotels + (trip.decisions?.length ? decide : '') + (trip.advice?.length ? `<h3>Good to know</h3>` + advice : '');
}

// ---------- panel: one day ----------

const isLodging = (id) => ['hotel', 'home', 'end'].includes(places[id]?.kind);
const lodgingIcon = (id) => ({ home: ICON.home, end: ICON.flag })[places[id].kind] ?? ICON.bed;

function stopPins(day) {
  let n = 0;
  return day.stops.map((s) => ({ ...s, n: s.place && !s.tip && !isLodging(s.place) ? ++n : null }));
}

function directionsUrl(day) {
  const pts = day.route.map((id) => places[id].coord);
  const via = pts.slice(1, -1).map(gmapsPoint).join('|');
  return `https://www.google.com/maps/dir/?api=1&travelmode=driving&origin=${gmapsPoint(pts[0])}&destination=${gmapsPoint(pts.at(-1))}${via ? '&waypoints=' + encodeURIComponent(via) : ''}`;
}

function renderDay(day) {
  const i = days.indexOf(day);
  const night = nightByDate.get(day.date);
  const warnings = trip.warnings.filter((w) => w.day === day.id);
  const prev = days[i - 1];
  const next = days[i + 1];

  const hotelCard = night
    ? `<div class="card"><p class="kicker">Tonight${night.nightNo > 1 ? `, night ${night.nightNo} here` : ''}</p>
        <h3><button type="button" class="stop" data-place="${esc(night.hotel.place)}">${esc(places[night.hotel.place].name)}</button></h3>
        <p class="meta">${esc(night.hotel.city)}</p></div>`
    : `<div class="card"><p class="kicker">Tonight</p><h3>${esc(sleepLabel(day))}</h3></div>`;

  $('#body').innerHTML = `
    <button type="button" class="back" data-day="overview">← Whole trip</button>
    <div class="day-head" style="--c:${legVar(day.leg)}">
      <p class="kicker">Day ${i + 1} of ${days.length} <i class="sep">·</i> ${esc(fmtDate(day.date, { weekday: 'long', month: 'long', day: 'numeric' }))}</p>
      <h2>${esc(day.title)}</h2>
      <p class="day-drive">${esc(day.drive)}</p>${drives(day) ? `<div class="day-facts"><span><b>${day.miles}</b> mi</span><span><b>${fmtHours(day.hours)}</b> driving</span></div>` : ''}
    </div>
    <ol class="timeline" style="--c:${legVar(day.leg)}">${stopPins(day).map((s) => {
      const pin = s.tip ? `<span class="pin tip">!</span>`
        : s.n ? `<span class="pin">${s.n}</span>`
        : s.place ? `<span class="pin lodging">${lodgingIcon(s.place)}</span>`
        : `<span class="pin plain"></span>`;
      const body = `<span class="t">${esc(s.time)}</span><p>${esc(s.text)}</p>`;
      const target = s.warning ? `data-warning="${esc(s.warning)}"` : s.place ? `data-place="${esc(s.place)}"` : '';
      return `<li class="${s.tip ? 'tip-row' : ''}">${pin}<div>${target ? `<button type="button" class="stop" ${target}>${body}</button>` : body}</div></li>`;
    }).join('')}
    </ol>
    ${warnings.map((w) => `<div class="card warn"><h3>${esc(w.name)}</h3><p>${esc(w.text)}</p></div>`).join('')}
    ${hotelCard}
    ${routeById.has(day.id) ? `<div class="actions">
      <a class="btn primary" href="${esc(directionsUrl(day))}" target="_blank" rel="noopener">Open this leg in Google Maps</a>
      <button type="button" class="btn" data-play-day="${esc(day.id)}">Drive this day</button>
    </div>` : ''}
    <div class="pager">
      ${prev ? `<button type="button" class="btn" data-day="${esc(prev.id)}">← ${esc(fmtDate(prev.date))}</button>` : '<span></span>'}
      ${next ? `<button type="button" class="btn" data-day="${esc(next.id)}">${esc(fmtDate(next.date))} →</button>` : ''}
    </div>`;
}

function render() {
  const day = dayById.get(state.view);
  day ? renderDay(day) : renderOverview();
  document.querySelectorAll('#strip button').forEach((b) => b.setAttribute('aria-current', String(b.dataset.day === state.view)));
  $('#panel').scrollTop = 0;
}

// ---------- map ----------

// Repaints the grey basemap with the --map-* colours from styles.css.
function tintBasemap() {
  const [land, park, water, road, border, text] = ['land', 'park', 'water', 'road', 'border', 'text'].map((n) => cssColor(`--map-${n}`));
  for (const { id, type } of map.getStyle().layers) {
    if (type === 'background') map.setPaintProperty(id, 'background-color', land);
    else if (type === 'fill') map.setPaintProperty(id, 'fill-color', id === 'water' ? water : /park|wood/.test(id) ? park : land);
    else if (type === 'line') map.setPaintProperty(id, 'line-color', /^waterway/.test(id) ? water : /^boundary/.test(id) ? border : /pier/.test(id) ? land : road);
    else if (type === 'symbol' && !/shield/.test(id)) {
      map.setPaintProperty(id, 'text-color', text);
      map.setPaintProperty(id, 'text-halo-color', /^water/.test(id) ? water : land);
    }
  }
}

const map = new maplibregl.Map({
  container: 'map',
  style: BASEMAP,
  bounds: boundsOf(routes.features.filter((f) => f.properties.kind === 'day').flatMap((f) => f.geometry.coordinates)),
  fitBoundsOptions: { padding: 50 },
  attributionControl: { compact: true },
});
map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'bottom-right');
map.addControl(new maplibregl.ScaleControl({ unit: 'imperial' }), 'bottom-left');

let colors = {};

// A chevron in the leg's colour with a halo, drawn once per leg colour.
function arrowImage(color, halo) {
  const s = 48;
  const c = document.createElement('canvas');
  c.width = c.height = s;
  const g = c.getContext('2d');
  g.lineCap = g.lineJoin = 'round';
  const chevron = () => { g.beginPath(); g.moveTo(16, 12); g.lineTo(32, 24); g.lineTo(16, 36); g.stroke(); };
  g.strokeStyle = halo; g.lineWidth = 12; chevron();
  g.strokeStyle = color; g.lineWidth = 6; chevron();
  return g.getImageData(0, 0, s, s);
}

const isSelected = () => ['==', ['get', 'id'], state.view];
const legColor = () => ['match', ['get', 'leg'], 'south', colors.south, 'stay', colors.stay, 'north', colors.north, colors.alt];

function addLayers() {
  colors = Object.fromEntries(Object.entries(LEG_VAR).map(([k, v]) => [k, cssColor(v)]));
  colors.warn = cssColor('--warn');
  colors.halo = cssColor('--bg');

  for (const leg of Object.keys(LEG_VAR)) {
    if (!map.hasImage('arrow-' + leg)) map.addImage('arrow-' + leg, arrowImage(colors[leg], colors.halo), { pixelRatio: 2 });
  }
  map.addSource('routes', { type: 'geojson', data: routes });
  map.addSource('trail', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  map.addSource('zones', {
    type: 'geojson',
    data: {
      type: 'FeatureCollection',
      features: trip.warnings.filter((w) => w.radiusKm).map((w) => ({
        type: 'Feature', properties: { id: w.id, day: w.day }, geometry: { type: 'Polygon', coordinates: [circlePolygon(w.coord, w.radiusKm)] },
      })),
    },
  });

  map.addLayer({ id: 'zone-fill', type: 'fill', source: 'zones', paint: { 'fill-color': colors.warn, 'fill-opacity': 0.18 } });
  map.addLayer({ id: 'zone-line', type: 'line', source: 'zones', paint: { 'line-color': colors.warn, 'line-width': 2, 'line-dasharray': [2, 1.5] } });

  map.addLayer({
    id: 'route-casing', type: 'line', source: 'routes', filter: ['==', ['get', 'kind'], 'day'],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': colors.halo, 'line-width': ['interpolate', ['linear'], ['zoom'], 4, 6, 10, 11] },
  });
  map.addLayer({
    id: 'route-line', type: 'line', source: 'routes', filter: ['==', ['get', 'kind'], 'day'],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': legColor(), 'line-width': ['interpolate', ['linear'], ['zoom'], 4, 3, 10, 6] },
  });
  map.addLayer({
    id: 'route-arrows', type: 'symbol', source: 'routes', filter: ['==', ['get', 'kind'], 'day'],
    layout: { 'symbol-placement': 'line', 'symbol-spacing': 120, 'icon-image': ['concat', 'arrow-', ['get', 'leg']], 'icon-size': ['interpolate', ['linear'], ['zoom'], 4, 0.6, 10, 0.9], 'icon-allow-overlap': true, 'icon-rotation-alignment': 'map' },
    paint: { 'icon-opacity': 1 },
  });
  map.addLayer({
    id: 'alt-line', type: 'line', source: 'routes',
    filter: ['in', ['get', 'id'], ['literal', [...state.alts]]],
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': colors.alt, 'line-width': 4, 'line-dasharray': [1.2, 1.6], 'line-opacity': 0.95 },
  });
  map.addLayer({
    id: 'trail', type: 'line', source: 'trail',
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': legColor(), 'line-width': ['interpolate', ['linear'], ['zoom'], 4, 5, 10, 8] },
  });
  styleRoutes();
}

// Dim legs that aren't the selected day; fade everything under a playback trail.
function styleRoutes() {
  if (!map.getLayer('route-line')) return;
  const playingFade = play.active ? 0.25 : null;
  const dim = (on, off) => (playingFade !== null ? playingFade * on : dayById.has(state.view) ? ['case', isSelected(), on, off] : on);
  map.setPaintProperty('route-line', 'line-opacity', dim(1, 0.22));
  map.setPaintProperty('route-casing', 'line-opacity', dim(1, 0.3));
  map.setPaintProperty('route-arrows', 'icon-opacity', dim(1, 0));
  map.setFilter('alt-line', ['in', ['get', 'id'], ['literal', [...state.alts]]]);
}

map.on('style.load', () => { tintBasemap(); addLayers(); });
// Stop names only once zoomed in far enough for them not to pile up.
const syncLabels = () => map.getContainer().classList.toggle('far', map.getZoom() < 11);
map.on('zoom', syncLabels);
syncLabels();

map.on('click', 'route-line', (e) => {
  const id = e.features[0]?.properties.id;
  if (id && id !== state.view && !play.active) go(id);
});
map.on('mouseenter', 'route-line', () => { map.getCanvas().style.cursor = 'pointer'; });
map.on('mouseleave', 'route-line', () => { map.getCanvas().style.cursor = ''; });

// ---------- markers ----------

function makeMarker(el, coord, popupHtml, label) {
  if (label) {
    const l = document.createElement('span');
    l.className = 'mk-label';
    l.textContent = label;
    el.append(l);
  }
  const m = new maplibregl.Marker({ element: el }).setLngLat(coord);
  if (popupHtml) m.setPopup(new maplibregl.Popup({ offset: 18, maxWidth: '300px' }).setHTML(popupHtml));
  return m.addTo(map);
}
const div = (cls, html = '') => {
  const el = document.createElement('div');
  el.className = 'mk ' + cls;
  el.innerHTML = html;
  return el;
};

const placeMarkers = new Map(); // place id -> marker (hotels, home, warnings: always shown)

function hotelPopup(h) {
  const nights = h.nights.map((n) => esc(fmtDate(n.date))).join('<br>');
  const link = h.unbooked ? '' : `<p><a href="https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(places[h.place].name + ', ' + h.city)}" target="_blank" rel="noopener">Open in Google Maps</a></p>`;
  return `<h4>${esc(places[h.place].name)}</h4><p class="meta">${esc(h.city)}</p><p>${nights}</p>${link}`;
}

function addFixedMarkers() {
  for (const h of trip.hotels) {
    const el = div('mk-hotel' + (h.unbooked ? ' tbd' : ''), ICON.bed);
    el.setAttribute('aria-label', `Hotel: ${places[h.place].name}`);
    placeMarkers.set(h.place, makeMarker(el, places[h.place].coord, hotelPopup(h)));
  }
  for (const [id, p] of Object.entries(places).filter(([, p]) => p.kind === 'home' || p.kind === 'end')) {
    placeMarkers.set(id, makeMarker(div('mk-home', lodgingIcon(id)), p.coord, `<h4>${esc(p.name)}</h4>${p.note ? `<p class="meta">${esc(p.note)}</p>` : ''}`, p.name));
  }
  for (const w of trip.warnings) {
    const d = dayById.get(w.day);
    placeMarkers.set('warn:' + w.id, makeMarker(div('mk-warn', ICON.warn), w.coord,
      `<h4>${esc(w.name)}</h4><p class="meta">${esc(fmtDate(d.date))}</p><p>${esc(w.text)}</p>`));
  }
}

let dayMarkers = [];
const stopMarkers = new Map(); // place id -> marker for the selected day

function showDayMarkers(day) {
  dayMarkers.forEach((m) => m.remove());
  dayMarkers = [];
  stopMarkers.clear();
  if (!day) return;
  const color = `var(${LEG_VAR[day.leg]})`;
  for (const s of stopPins(day)) {
    if (!s.n) continue;
    const ids = [s.place, ...(s.also ?? [])];
    ids.forEach((id, k) => {
      if (placeMarkers.has(id) || stopMarkers.has(id)) return;
      const p = places[id];
      const el = k === 0 ? div('mk-stop', String(s.n)) : div('mk-also');
      el.style.setProperty('--c', color);
      const m = makeMarker(el, p.coord, `<h4>${esc(p.name)}</h4><p class="meta">${esc(s.time)}</p><p>${esc(s.text)}</p>`, p.name);
      dayMarkers.push(m);
      stopMarkers.set(id, m);
    });
  }
}

function openPlace(id) {
  const m = stopMarkers.get(id) ?? placeMarkers.get(id);
  const coord = places[id]?.coord ?? m?.getLngLat().toArray();
  if (!coord) return;
  map.flyTo({ center: coord, zoom: Math.max(map.getZoom(), 14), pitch: 45, essential: false });
  map.once('moveend', () => { if (m && !m.getPopup().isOpen()) m.togglePopup(); });
  scrollToMapOnPhone();
}

// ---------- navigation ----------

const isPhone = () => matchMedia('(max-width: 720px)').matches;
function scrollToMapOnPhone() { if (isPhone()) window.scrollTo({ top: 0, behavior: reduceMotion.matches ? 'auto' : 'smooth' }); }

function fitView() {
  const day = dayById.get(state.view);
  const coords = day
    ? [...(routeById.get(day.id)?.geometry.coordinates ?? []), ...day.stops.flatMap((s) => [s.place, ...(s.also ?? [])]).filter(Boolean).map((id) => places[id].coord)]
    : routes.features.filter((f) => f.properties.kind === 'day' || state.alts.has(f.properties.id)).flatMap((f) => f.geometry.coordinates);
  map.fitBounds(boundsOf(coords), { maxZoom: day && !routeById.has(day.id) ? 11 : 12, padding: isPhone() ? { top: 76, bottom: 40, left: 30, right: 56 } : { top: 90, bottom: 60, left: 70, right: 80 }, pitch: 0, bearing: 0, duration: reduceMotion.matches ? 0 : 1600 });
}

function go(view, { fromHash = false, fit = true } = {}) {
  state.view = dayById.has(view) ? view : 'overview';
  if (!fromHash) {
    const hash = state.view === 'overview' ? '' : '#' + state.view;
    if (location.hash !== hash) history.replaceState(null, '', hash || location.pathname);
  }
  document.querySelectorAll('.maplibregl-popup').forEach((p) => p.remove());
  render();
  showDayMarkers(dayById.get(state.view));
  styleRoutes();
  if (fit) fitView();
}

function toggleAlt(id) {
  state.alts.has(id) ? state.alts.delete(id) : state.alts.add(id);
  persist();
  styleRoutes();
  render();
  const alt = altById.get(id);
  if (state.alts.has(id)) {
    const f = routeById.get(id);
    map.fitBounds(boundsOf(f.geometry.coordinates), { padding: 80, pitch: 0, duration: reduceMotion.matches ? 0 : 1400 });
    toast(`${alt.label}: ${alt.effect}`, 5000);
    scrollToMapOnPhone();
  }
}

let toastTimer;
function toast(text, ms = 2600) {
  const t = $('#toast');
  t.textContent = text;
  t.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('on'), ms);
}

// ---------- play the trip ----------

const play = { active: false, paused: false, leg: 0, done: 0, last: 0, rest: 0, only: null, raf: 0, car: null, trail: [] };
const PAUSE_AT_NIGHT_MS = 1400;
const legDuration = (d) => 2600 + d.miles * 9; // ms on screen per day

function pointAt(leg, miles) {
  const { coords, cum } = leg;
  let i = cum.findIndex((c) => c >= miles);
  if (i <= 0) return { pos: coords[Math.max(i, 0)], idx: Math.max(i, 0), heading: bearing(coords[0], coords[1]) };
  const t = (miles - cum[i - 1]) / (cum[i] - cum[i - 1] || 1);
  const a = coords[i - 1], b = coords[i];
  return { pos: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], idx: i, heading: bearing(a, b) };
}

function hudUpdate(d, frac) {
  const i = days.indexOf(d);
  const before = days.slice(0, i);
  const miles = before.reduce((s, x) => s + x.miles, 0) + d.miles * frac;
  const hours = before.reduce((s, x) => s + x.hours, 0) + d.hours * frac;
  const nights = hotelNights.filter((n) => n.date < d.date || (frac >= 1 && n.date === d.date)).length;
  $('#hud').style.setProperty('--c', legVar(d.leg));
  $('#hud-date').textContent = `Day ${i + 1}, ${fmtDate(d.date)}`;
  $('#hud-title').textContent = d.drive;
  $('#hud-stats').innerHTML = [[fmtNum(miles), 'miles'], [hours.toFixed(1), 'hours'], [nights, 'nights']]
    .map(([v, l]) => `<div><dt>${l}</dt><dd>${v}</dd></div>`).join('');
}

function setTrail(features) {
  map.getSource('trail')?.setData({ type: 'FeatureCollection', features });
}

function startPlay(onlyDay = null) {
  stopPlay();
  map.stop();
  go('overview', { fit: false });
  Object.assign(play, { active: true, paused: false, only: onlyDay, leg: onlyDay ? playLegs.findIndex((l) => l.day.id === onlyDay) : 0, done: 0, rest: 0, last: 0, trail: [] });
  if (onlyDay) {
    state.view = onlyDay;
    render();
    showDayMarkers(dayById.get(onlyDay));
  }
  const el = div('mk-car', ICON.car);
  el.style.color = colors[playLegs[play.leg].day.leg];
  play.car = new maplibregl.Marker({ element: el, rotationAlignment: 'map', pitchAlignment: 'map' }).setLngLat(playLegs[play.leg].coords[0]).addTo(map);
  $('#hud').hidden = false;
  $('#hud-pause').textContent = 'Pause';
  $('#play').textContent = 'Restart';
  styleRoutes();
  hudUpdate(playLegs[play.leg].day, 0);
  scrollToMapOnPhone();
  const first = playLegs[play.leg];
  map.flyTo({ center: first.coords[0], zoom: onlyDay ? 8 : 6.3, pitch: 50, bearing: 0, duration: reduceMotion.matches ? 0 : 1500, essential: false });
  map.once('moveend', () => { if (play.active) play.raf = requestAnimationFrame(tick); });
}

function tick(now) {
  if (!play.active) return;
  play.raf = requestAnimationFrame(tick);
  if (play.paused) { play.last = now; return; }
  const dt = play.last ? Math.min(now - play.last, 100) : 16;
  play.last = now;

  if (play.rest > 0) { play.rest -= dt; if (play.rest <= 0) nextLeg(); return; }

  const leg = playLegs[play.leg];
  const step = reduceMotion.matches ? 1 : dt / legDuration(leg.day);
  play.done = Math.min(1, play.done + step);
  const { pos, idx, heading } = pointAt(leg, play.done * leg.length);

  play.car.setLngLat(pos).setRotation(heading);
  if (!reduceMotion.matches) map.jumpTo({ center: pos });
  const traveled = [...leg.coords.slice(0, idx), pos];
  setTrail([...play.trail, { type: 'Feature', properties: { leg: leg.day.leg }, geometry: { type: 'LineString', coordinates: traveled } }]);
  hudUpdate(leg.day, play.done);

  if (play.done >= 1) {
    play.trail.push({ type: 'Feature', properties: { leg: leg.day.leg }, geometry: { type: 'LineString', coordinates: leg.coords } });
    const night = nightByDate.get(leg.day.date);
    // Stay-put days between this leg and the next get a mention instead of a drive.
    const i = days.indexOf(leg.day);
    const next = playLegs[play.leg + 1]?.day;
    const stays = play.only || !next ? [] : days.slice(i + 1, days.indexOf(next));
    const text = [night ? `Night ${hotelNights.indexOf(night) + 1}: ${places[night.hotel.place].name}` : `Arrived: ${sleepLabel(leg.day)}`,
      ...stays.map((d) => `${fmtDate(d.date)}: ${d.title}`)].join('. ');
    play.rest = (reduceMotion.matches ? 2200 : PAUSE_AT_NIGHT_MS) + stays.length * 1600;
    toast(text, play.rest + 400);
  }
}

function nextLeg() {
  if (play.only || play.leg >= playLegs.length - 1) { finishPlay(); return; }
  play.leg += 1;
  play.done = 0;
  play.car.getElement().style.color = colors[playLegs[play.leg].day.leg];
}

function finishPlay() {
  cancelAnimationFrame(play.raf);
  $('#hud-pause').textContent = 'Replay';
  play.paused = true;
  play.finished = true;
}

function stopPlay() {
  cancelAnimationFrame(play.raf);
  play.car?.remove();
  Object.assign(play, { active: false, paused: false, finished: false, car: null, trail: [] });
  setTrail([]);
  $('#hud').hidden = true;
  $('#play').textContent = 'Play the trip';
  styleRoutes();
}

// ---------- events ----------

document.addEventListener('click', (e) => {
  const t = e.target.closest('button, a');
  if (!t) return;
  const d = t.dataset;
  if (d.day) { if (play.active) stopPlay(); go(d.day); if (d.day !== 'overview') scrollToMapOnPhone(); }
  else if (d.place) openPlace(d.place);
  else if (d.warning) {
    const w = trip.warnings.find((x) => x.id === d.warning);
    map.flyTo({ center: w.coord, zoom: 13, pitch: 40, essential: false });
    map.once('moveend', () => { const m = placeMarkers.get('warn:' + w.id); if (!m.getPopup().isOpen()) m.togglePopup(); });
    scrollToMapOnPhone();
  }
  else if (d.alt) toggleAlt(d.alt);
  else if (d.playDay) startPlay(d.playDay);
});

document.addEventListener('change', (e) => {
  const id = e.target.dataset?.tick;
  if (!id) return;
  e.target.checked ? state.ticks.add(id) : state.ticks.delete(id);
  persist();
});

$('#play').addEventListener('click', () => startPlay());
$('#overview').addEventListener('click', () => { stopPlay(); go('overview'); });
$('#hud-stop').addEventListener('click', () => { const v = play.only; stopPlay(); go(v ?? 'overview'); });
$('#hud-pause').addEventListener('click', () => {
  if (play.finished) { startPlay(play.only); return; }
  play.paused = !play.paused;
  $('#hud-pause').textContent = play.paused ? 'Resume' : 'Pause';
});

document.addEventListener('keydown', (e) => {
  if (e.target.closest('input, textarea, select') || e.altKey || e.ctrlKey || e.metaKey) return;
  const i = days.findIndex((d) => d.id === state.view);
  if (e.key === 'ArrowRight' && i < days.length - 1) { stopPlay(); go(days[i + 1].id); }
  else if (e.key === 'ArrowLeft') { stopPlay(); go(i > 0 ? days[i - 1].id : 'overview'); }
  else if (e.key === 'Escape') { stopPlay(); go('overview'); }
});

window.addEventListener('hashchange', () => { stopPlay(); go(location.hash.slice(1), { fromHash: true }); });

// ---------- boot ----------

renderHeader();
addFixedMarkers();
map.once('load', () => {
  // The compact attribution starts expanded; keep it as the small (i) button until asked.
  document.querySelector('.maplibregl-compact-show')?.classList.remove('maplibregl-compact-show');
  go(location.hash.slice(1), { fromHash: true });
});
