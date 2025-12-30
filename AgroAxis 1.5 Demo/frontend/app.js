// Beep via WebAudio: il contesto parte al click "Avvia GPS"
let audioCtx = null;
function beep(ms = 1000, freq = 880) {
  try {
    if (!audioCtx) return;
    const o = audioCtx.createOscillator();
    const g = audioCtx.createGain();
    o.connect(g); g.connect(audioCtx.destination);
    o.type = 'sine'; o.frequency.value = freq;
    g.gain.value = 0.05;
    o.start();
    setTimeout(() => { o.stop(); }, ms);
  } catch (e) {}
}

let map, mapReady = false;
let clickListener = null;
let vertexMarkers = [];
let pointSourceId = 'points-source';
let fieldSourceId = 'field-source';
let workSourceId = 'work-source';
let userAccuracySourceId = 'user-accuracy';
let currentPath = [];
let addFromMap = true;

// Ogni punto: { lat, lng, planted: false, key: "lat,lng" }
let lastPoints = [];
const promptedKeys = new Set();
let pendingPointKey = null;

// Proximity Alert: soglia configurabile (metri)
const PROXIMITY_THRESHOLD = 0.5; // metri

// Debounce per evitare sfarfallamento della notifica
let proximityCheckTimeout = null;
let lastProximityCheck = null;
let currentProximityPoint = null;
const PROXIMITY_DEBOUNCE_MS = 500; // ms di debounce

let mode = 'planting';

// ======= POI (Punti di Interesse) =======
let poiMarkers = []; // Array di { marker, data }
let poiPlacementMode = false; // Modalità posizionamento POI attiva
let poiClickListener = null;

// Chiave localStorage per attività e POI
const ACTIVITIES_STORAGE_KEY = 'agroAxisActivities';
const POI_STORAGE_KEY = 'agroAxisPOI';

// GPS (browser + serial)
let gpsManager = null;
let watchId = null;
let followPos = false;
let userMarker = null;

// === NTRIP / Serial writer ===
let wsNtrip = null;        // WebSocket verso il bridge
let lastGgaAt = 0;         // throttle GGA

// Utilità
const $ = (id) => document.getElementById(id);
const fmt = (n) => new Intl.NumberFormat('it-IT', { maximumFractionDigits: 2 }).format(n);
const pointKey = (lat, lng) => `${lat.toFixed(6)},${lng.toFixed(6)}`;
const emptyPolygonFeature = () => ({ type: 'FeatureCollection', features: [] });

function mergePlantedState(newArr, oldArr) {
  const oldMap = new Map(oldArr.map(p => [pointKey(p.lat, p.lng), p.planted === true]));
  newArr.forEach(p => {
    const k = pointKey(p.lat, p.lng);
    p.key = k;
    p.planted = oldMap.get(k) || false;
  });
}

// ======= FULLSCREEN =======
function goFullscreen(){
  const el = document.documentElement;
  if (!document.fullscreenElement && el.requestFullscreen) {
    el.requestFullscreen().catch(()=>{});
  }
}
function tryFullscreen() {
  const el = document.documentElement;
  if (!document.fullscreenElement && el.requestFullscreen) {
    el.requestFullscreen().catch(()=>{});
  }
}
document.addEventListener('DOMContentLoaded', () => {
  setTimeout(tryFullscreen, 300);
  const onceGo = () => { tryFullscreen(); document.removeEventListener('click', onceGo); document.removeEventListener('touchstart', onceGo); };
  document.addEventListener('click', onceGo, { once: true });
  document.addEventListener('touchstart', onceGo, { once: true });
});

// ======= UI Notifica di Prossimità =======
function showProximityAlert(pointKey, distance) {
  pendingPointKey = pointKey;
  currentProximityPoint = pointKey;
  
  const pointIndex = lastPoints.findIndex(p => p.key === pointKey);
  const pointNumber = pointIndex >= 0 ? pointIndex + 1 : '?';
  
  $('proximityText').textContent = `Punto ${pointNumber} - Distanza: ${fmt(distance)} m`;
  $('proximityAlert').style.display = 'block';
  
  // Vibrazione e suono
  if (navigator.vibrate) navigator.vibrate([200, 100, 200]);
  beep(200, 880);
}

function hideProximityAlert() {
  pendingPointKey = null;
  currentProximityPoint = null;
  $('proximityAlert').style.display = 'none';
}

// Funzioni legacy per compatibilità
function showConfirm(text, key) {
  showProximityAlert(key, 0);
}
function hideConfirm() {
  hideProximityAlert();
}

// ======= Inizializza mappa =======
function initMap() {
  mapboxgl.accessToken = (typeof CONFIG !== 'undefined' && CONFIG.MAPBOX_TOKEN) ? CONFIG.MAPBOX_TOKEN : '';
  map = new mapboxgl.Map({
    container: 'map',
    style: 'mapbox://styles/mapbox/satellite-streets-v12',
    center: [16.588, 38.905], // [lng, lat]
    zoom: 16,
    pitch: 0
  });
  map.addControl(new mapboxgl.NavigationControl());

  map.on('load', () => {
    mapReady = true;
    map.addSource(fieldSourceId, { type: 'geojson', data: emptyPolygonFeature() });
    map.addLayer({
      id: 'field-fill',
      type: 'fill',
      source: fieldSourceId,
      paint: { 'fill-color': '#2b3756', 'fill-opacity': 0.25 }
    });
    map.addLayer({
      id: 'field-line',
      type: 'line',
      source: fieldSourceId,
      paint: { 'line-color': '#3d5afe', 'line-width': 2, 'line-opacity': 0.9 }
    });

    map.addSource(workSourceId, { type: 'geojson', data: emptyPolygonFeature() });
    map.addLayer({
      id: 'work-fill',
      type: 'fill',
      source: workSourceId,
      paint: { 'fill-color': '#365a20', 'fill-opacity': 0.25 }
    });
    map.addLayer({
      id: 'work-line',
      type: 'line',
      source: workSourceId,
      paint: { 'line-color': '#7cd67a', 'line-width': 2, 'line-opacity': 0.9 }
    });

    map.addSource(pointSourceId, {
      type: 'geojson',
      data: { type: 'FeatureCollection', features: [] }
    });
    map.addLayer({
      id: 'points-layer',
      type: 'circle',
      source: pointSourceId,
      paint: {
        'circle-radius': [
          'interpolate', ['linear'], ['zoom'],
          14, 3,
          20, 6
        ],
        'circle-color': ['case', ['==', ['get', 'planted'], 1], '#ff6b6b', '#9cc3ff'],
        'circle-stroke-color': '#0b1020',
        'circle-stroke-width': 1
      }
    });

    map.addSource(userAccuracySourceId, { type: 'geojson', data: emptyPolygonFeature() });
    map.addLayer({
      id: 'user-accuracy-fill',
      type: 'fill',
      source: userAccuracySourceId,
      paint: { 'fill-color': '#56d364', 'fill-opacity': 0.1 }
    });
    map.addLayer({
      id: 'user-accuracy-line',
      type: 'line',
      source: userAccuracySourceId,
      paint: { 'line-color': '#56d364', 'line-width': 1, 'line-opacity': 0.4 }
    });

    enableMapClick(true);
    bindUI();
    updateModeUI();

    document.getElementById('maps-warning').style.display = 'none';
  });

  map.on('error', () => {
    document.getElementById('maps-warning').style.display = 'block';
  });
}

function bindUI() {
  $('mode').addEventListener('change', () => { mode = $('mode').value; updateModeUI(); });

  $('btnAddFromMap').addEventListener('click', () => {
    addFromMap = !addFromMap;
    $('btnAddFromMap').innerHTML = addFromMap ? 'Aggiunta da mappa: <b>ATTIVA</b>' : 'Aggiunta da mappa: <b>SPENTA</b>';
    enableMapClick(addFromMap);
  });

  $('btnClear').addEventListener('click', () => {
    clearAll(); setStatus('Pulito. Inserisci nuovi vertici o clicca sulla mappa.');
  });

  $('btnCompute').addEventListener('click', () => {
    // Validazione nome progetto
    const projectName = $('project-name').value.trim();
    if (!projectName) {
      alert('Inserisci un nome per il progetto prima di calcolare.');
      $('project-name').focus();
      return;
    }
    
    parseTextareaIntoPath();
    if (currentPath.length < 3) { setError('Inserisci almeno 3 vertici.'); return; }
    
    // Esegui il calcolo
    if (mode === 'planting') computeAndRenderPlanting(projectName);
    else computeAndRenderFence(projectName);
  });

  $('btnExport').addEventListener('click', () => {
    if (!lastPoints.length) { setError('Nessun punto da esportare. Esegui il calcolo.'); return; }
    exportCSV(lastPoints, mode === 'planting' ? 'punti_piantagione.csv' : 'punti_recinzione.csv');
  });

  $('coords').addEventListener('input', () => {
    parseTextareaIntoPath();
    renderVertices();
  });

  // GPS
  $('btnGPS').addEventListener('click', toggleGPS);
  $('btnFollow').addEventListener('click', () => {
    followPos = !followPos;
    $('btnFollow').textContent = followPos ? 'Segui posizione (ON)' : 'Segui posizione';
  });

  // Notifica di prossimità - nuovi pulsanti
  $('btnProximityConfirm').addEventListener('click', () => {
    if (!pendingPointKey) { hideProximityAlert(); return; }
    const idx = lastPoints.findIndex(p => p.key === pendingPointKey);
    if (idx >= 0) {
      lastPoints[idx].planted = true;
      updatePointSourceFromLastPoints();
      beep(100, 600); // Suono di conferma
    }
    hideProximityAlert();
    // Rimuovi dalla lista dei punti già richiesti per permettere di riprovare se necessario
    promptedKeys.delete(pendingPointKey);
  });
  $('btnProximityCancel').addEventListener('click', () => {
    hideProximityAlert();
    // Rimuovi dalla lista per permettere di riprovare quando si riavvicina
    if (pendingPointKey) {
      promptedKeys.delete(pendingPointKey);
    }
  });

  // Barra conferma legacy (mantenuta per compatibilità)
  $('btnConfirmYes').addEventListener('click', () => {
    if (!pendingPointKey) { hideConfirm(); return; }
    const idx = lastPoints.findIndex(p => p.key === pendingPointKey);
    if (idx >= 0) {
      lastPoints[idx].planted = true;
      updatePointSourceFromLastPoints();
    }
    hideConfirm();
  });
  $('btnConfirmNo').addEventListener('click', hideConfirm);

  // NTRIP buttons
  $('btnNtrip').addEventListener('click', connectNTRIP);
  $('btnNtripDis').addEventListener('click', disconnectNTRIP);
  
  // POI (Punti di Interesse)
  $('btnAddPOI').addEventListener('click', togglePOIPlacementMode);
  
  // Carica POI salvati
  loadPOIFromStorage();
}

function updateModeUI() {
  const planting = mode === 'planting';
  $('plantingParams').classList.toggle('hidden', !planting);
  $('fenceParams').classList.toggle('hidden', planting);

  $('legendWork').style.visibility = planting ? 'visible' : 'hidden';
  $('metricTitle').textContent = planting ? 'Superficie Utile' : 'Perimetro Terreno';
  $('metricTag').textContent   = planting ? 'm²' : 'metri';
  $('metricValue').textContent = '—';
  $('pointCount').textContent = '—';
  setStatus('Modalità: ' + (planting ? 'Piantagione' : 'Recinzione') + '.');
}

function enableMapClick(on) {
  if (!map) return;
  if (clickListener) { map.off('click', clickListener); clickListener = null; }
  if (on) {
    clickListener = (ev) => {
      const { lng, lat } = ev.lngLat;
      currentPath.push({ lat, lng });
      appendToTextarea(lng, lat);
      renderVertices();
    };
    map.on('click', clickListener);
  }
}

function appendToTextarea(lng, lat) {
  const t = $('coords');
  const line = `${lng.toFixed(6)},${lat.toFixed(6)}`;
  t.value = (t.value.trim() ? (t.value.trim() + '\n') : '') + line;
}

function parseTextareaIntoPath() {
  const lines = $('coords').value.split('\n').map(x => x.trim()).filter(Boolean);
  const pts = [];
  for (const line of lines) {
    const parts = line.split(/[,;\s]+/).map(Number);
    if (parts.length >= 2 && isFinite(parts[0]) && isFinite(parts[1])) {
      pts.push({ lat: parts[1], lng: parts[0] });
    }
  }
  currentPath = pts;
}

function clearAll() {
  $('coords').value = '';
  currentPath = [];
  lastPoints = [];
  promptedKeys.clear();
  hideProximityAlert();
  if (proximityCheckTimeout) {
    clearTimeout(proximityCheckTimeout);
    proximityCheckTimeout = null;
  }
  clearMarkers();
  clearPointOverlay();
  setGeoJSON(fieldSourceId, emptyPolygonFeature());
  setGeoJSON(workSourceId, emptyPolygonFeature());
  $('areaTot').textContent = '—';
  $('metricValue').textContent = '—';
  $('pointCount').textContent = '—';
}

function clearMarkers() {
  vertexMarkers.forEach(m => m.remove());
  vertexMarkers = [];
}
function clearPointOverlay() {
  setGeoJSON(pointSourceId, { type: 'FeatureCollection', features: [] });
}

function renderVertices() {
  clearMarkers();
  const poly = pathToPolygonFeature(currentPath);
  setGeoJSON(fieldSourceId, poly || emptyPolygonFeature());
  currentPath.forEach((p, i) => {
    const el = document.createElement('div');
    el.className = 'vertex-marker';
    el.textContent = String(i + 1);
    el.style.width = '20px';
    el.style.height = '20px';
    el.style.borderRadius = '10px';
    el.style.background = '#9cc3ff';
    el.style.color = '#0b1020';
    el.style.fontSize = '12px';
    el.style.display = 'flex';
    el.style.alignItems = 'center';
    el.style.justifyContent = 'center';
    el.style.border = '1px solid #0b1020';
    el.style.pointerEvents = 'none';
    const m = new mapboxgl.Marker(el).setLngLat([p.lng, p.lat]).addTo(map);
    vertexMarkers.push(m);
  });
  if (currentPath.length) {
    const bounds = currentPath.reduce((b, p) => b.extend([p.lng, p.lat]), new mapboxgl.LngLatBounds([currentPath[0].lng, currentPath[0].lat], [currentPath[0].lng, currentPath[0].lat]));
    map.fitBounds(bounds, { padding: 30, maxZoom: 19 });
  }
}

function setStatus(msg) { $('status').textContent = msg; $('status').className = 'tag'; }
function setWarn(msg) { $('status').textContent = msg; $('status').className = 'tag warn'; }
function setError(msg) { $('status').textContent = msg; $('status').className = 'tag err'; }

function setGeoJSON(id, data) {
  if (!map || !mapReady) return;
  const src = map.getSource(id);
  if (src) src.setData(data);
}

function updatePointSourceFromLastPoints() {
  setGeoJSON(pointSourceId, {
    type: 'FeatureCollection',
    features: lastPoints.map(p => ({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [p.lng, p.lat] },
      properties: { planted: p.planted ? 1 : 0 }
    }))
  });
}

function pathToPolygonFeature(path) {
  if (!path || path.length < 3) return null;
  const ring = path.map(p => [p.lng, p.lat]);
  const first = ring[0], last = ring[ring.length - 1];
  if (first[0] !== last[0] || first[1] !== last[1]) ring.push([first[0], first[1]]);
  return { type: 'Feature', geometry: { type: 'Polygon', coordinates: [ring] }, properties: {} };
}

function toTurfPolygon(path) {
  const ring = path.map(p => [p.lng, p.lat]);
  const first = ring[0], last = ring[ring.length - 1];
  if (!first || !last) return null;
  if (first[0] !== last[0] || first[1] !== last[1]) ring.push([first[0], first[1]]);
  return turf.polygon([ring]);
}

// ======= ACTIVITY LOG (localStorage) =======
/**
 * Salva una nuova attività nel localStorage
 * @param {string} nome - Nome del progetto
 * @param {number} punti - Numero di punti calcolati
 * @param {string} tipo - Tipo di calcolo (piantagione/recinzione)
 */
function saveActivity(nome, punti, tipo) {
  try {
    const activities = JSON.parse(localStorage.getItem(ACTIVITIES_STORAGE_KEY) || '[]');
    const newActivity = {
      id: Date.now(),
      data: new Date().toISOString(),
      nome: nome,
      dettagli: `${punti} ${tipo === 'planting' ? 'piante' : 'paletti'}`,
      tipo: tipo
    };
    // Aggiungi in cima (unshift)
    activities.unshift(newActivity);
    // Mantieni max 50 attività per non appesantire localStorage
    if (activities.length > 50) activities.length = 50;
    localStorage.setItem(ACTIVITIES_STORAGE_KEY, JSON.stringify(activities));
  } catch (e) {
    console.error('Errore salvataggio attività:', e);
  }
}

/**
 * Carica e renderizza le attività recenti nella Home
 * Mostra max 5 elementi
 */
function renderRecentActivities() {
  const container = $('recent-activities-list');
  const emptyMsg = $('activities-empty');
  const badge = $('activities-badge');
  
  if (!container) return;
  
  try {
    const activities = JSON.parse(localStorage.getItem(ACTIVITIES_STORAGE_KEY) || '[]');
    
    if (activities.length === 0) {
      container.innerHTML = '';
      if (emptyMsg) emptyMsg.style.display = 'block';
      if (badge) badge.textContent = '—';
      return;
    }
    
    if (emptyMsg) emptyMsg.style.display = 'none';
    
    // Mostra max 5 attività
    const recentActivities = activities.slice(0, 5);
    
    // Aggiorna badge
    if (badge) {
      const today = new Date().toDateString();
      const todayCount = activities.filter(a => new Date(a.data).toDateString() === today).length;
      badge.textContent = todayCount > 0 ? `Oggi: ${todayCount}` : 'Recenti';
    }
    
    // Genera HTML
    container.innerHTML = recentActivities.map(activity => {
      const date = new Date(activity.data);
      const timeAgo = getTimeAgo(date);
      const dotColor = activity.tipo === 'planting' ? '#7c9cff' : '#ffb454';
      
      return `
        <div class="activity-item">
          <div class="activity-dot" style="background:${dotColor}"></div>
          <div>
            <div class="activity-title">${escapeHtml(activity.nome)}</div>
            <div class="activity-time">${activity.dettagli} • ${timeAgo}</div>
          </div>
        </div>
      `;
    }).join('');
    
  } catch (e) {
    console.error('Errore caricamento attività:', e);
    container.innerHTML = '';
    if (emptyMsg) emptyMsg.style.display = 'block';
  }
}

/**
 * Calcola tempo trascorso in formato leggibile
 */
function getTimeAgo(date) {
  const now = new Date();
  const diffMs = now - date;
  const diffMins = Math.floor(diffMs / 60000);
  const diffHours = Math.floor(diffMs / 3600000);
  const diffDays = Math.floor(diffMs / 86400000);
  
  if (diffMins < 1) return 'Adesso';
  if (diffMins < 60) return `${diffMins} min fa`;
  if (diffHours < 24) return `${diffHours} ore fa`;
  if (diffDays === 1) return 'Ieri';
  if (diffDays < 7) return `${diffDays} giorni fa`;
  return date.toLocaleDateString('it-IT');
}

/**
 * Escape HTML per prevenire XSS
 */
function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

// ======= POI (Punti di Interesse) =======
/**
 * Attiva/disattiva la modalità posizionamento POI
 */
function togglePOIPlacementMode() {
  const btn = $('btnAddPOI');
  const info = $('poiInfo');
  const poiName = $('poi-name').value.trim();
  
  if (!poiPlacementMode) {
    // Attiva modalità posizionamento
    if (!poiName) {
      alert('Inserisci un nome per il punto di interesse.');
      $('poi-name').focus();
      return;
    }
    
    poiPlacementMode = true;
    btn.classList.add('active');
    btn.textContent = 'Clicca sulla Mappa...';
    info.textContent = '👆 Clicca sulla mappa per posizionare il POI';
    
    // Disattiva temporaneamente il click per i vertici
    if (addFromMap) {
      enableMapClick(false);
    }
    
    // Aggiungi listener per POI
    poiClickListener = (ev) => {
      const { lng, lat } = ev.lngLat;
      addPOIMarker(lng, lat, poiName, $('poi-type').value);
      
      // Disattiva modalità dopo il posizionamento
      deactivatePOIMode();
    };
    map.on('click', poiClickListener);
    
    // Cambia cursore
    map.getCanvas().style.cursor = 'crosshair';
    
  } else {
    // Disattiva modalità
    deactivatePOIMode();
  }
}

/**
 * Disattiva la modalità posizionamento POI
 */
function deactivatePOIMode() {
  const btn = $('btnAddPOI');
  const info = $('poiInfo');
  
  poiPlacementMode = false;
  btn.classList.remove('active');
  btn.textContent = 'Posiziona Punto sulla Mappa';
  info.textContent = 'POI posizionato! Puoi aggiungerne altri.';
  
  // Rimuovi listener POI
  if (poiClickListener) {
    map.off('click', poiClickListener);
    poiClickListener = null;
  }
  
  // Ripristina cursore
  map.getCanvas().style.cursor = '';
  
  // Riattiva click per vertici se era attivo
  if (addFromMap) {
    enableMapClick(true);
  }
  
  // Pulisci input nome
  $('poi-name').value = '';
}

/**
 * Aggiunge un marker POI sulla mappa
 */
function addPOIMarker(lng, lat, name, type) {
  // Crea elemento marker personalizzato
  const el = document.createElement('div');
  el.className = 'poi-marker';
  el.style.width = '32px';
  el.style.height = '32px';
  el.style.borderRadius = '50%';
  el.style.background = '#a855f7';
  el.style.border = '3px solid #ffffff';
  el.style.boxShadow = '0 2px 8px rgba(168, 85, 247, 0.5)';
  el.style.display = 'flex';
  el.style.alignItems = 'center';
  el.style.justifyContent = 'center';
  el.style.fontSize = '16px';
  el.style.cursor = 'pointer';
  
  // Icona in base al tipo
  const icons = {
    warehouse: '🏭',
    lab: '🔬',
    office: '🏢',
    water: '💧',
    power: '⚡',
    other: '📌'
  };
  el.textContent = icons[type] || '📌';
  
  // Crea popup
  const typeLabels = {
    warehouse: 'Magazzino',
    lab: 'Laboratorio',
    office: 'Ufficio',
    water: 'Punto Acqua',
    power: 'Punto Elettrico',
    other: 'Altro'
  };
  
  const poiId = Date.now();
  const popupHTML = `
    <div class="poi-popup-content">
      <div class="poi-popup-title">${escapeHtml(name)}</div>
      <div class="poi-popup-type">${icons[type]} ${typeLabels[type]}</div>
      <button class="poi-popup-delete" onclick="deletePOI(${poiId})">🗑️ Elimina</button>
    </div>
  `;
  
  const popup = new mapboxgl.Popup({
    offset: 20,
    className: 'poi-popup'
  }).setHTML(popupHTML);
  
  // Crea marker
  const marker = new mapboxgl.Marker(el)
    .setLngLat([lng, lat])
    .setPopup(popup)
    .addTo(map);
  
  // Salva riferimento
  const poiData = {
    id: poiId,
    lng: lng,
    lat: lat,
    name: name,
    type: type
  };
  
  poiMarkers.push({ marker, data: poiData });
  
  // Salva nel localStorage
  savePOIToStorage();
  
  // Feedback
  beep(100, 600);
}

/**
 * Elimina un POI
 */
function deletePOI(poiId) {
  const index = poiMarkers.findIndex(p => p.data.id === poiId);
  if (index >= 0) {
    poiMarkers[index].marker.remove();
    poiMarkers.splice(index, 1);
    savePOIToStorage();
  }
}

// Rendi deletePOI accessibile globalmente per il popup
window.deletePOI = deletePOI;

/**
 * Salva i POI nel localStorage
 */
function savePOIToStorage() {
  try {
    const poiData = poiMarkers.map(p => p.data);
    localStorage.setItem(POI_STORAGE_KEY, JSON.stringify(poiData));
  } catch (e) {
    console.error('Errore salvataggio POI:', e);
  }
}

/**
 * Carica i POI dal localStorage
 */
function loadPOIFromStorage() {
  try {
    const savedPOI = JSON.parse(localStorage.getItem(POI_STORAGE_KEY) || '[]');
    savedPOI.forEach(poi => {
      addPOIMarkerFromStorage(poi);
    });
  } catch (e) {
    console.error('Errore caricamento POI:', e);
  }
}

/**
 * Aggiunge un marker POI dal localStorage (senza salvare di nuovo)
 */
function addPOIMarkerFromStorage(poi) {
  const el = document.createElement('div');
  el.className = 'poi-marker';
  el.style.width = '32px';
  el.style.height = '32px';
  el.style.borderRadius = '50%';
  el.style.background = '#a855f7';
  el.style.border = '3px solid #ffffff';
  el.style.boxShadow = '0 2px 8px rgba(168, 85, 247, 0.5)';
  el.style.display = 'flex';
  el.style.alignItems = 'center';
  el.style.justifyContent = 'center';
  el.style.fontSize = '16px';
  el.style.cursor = 'pointer';
  
  const icons = {
    warehouse: '🏭',
    lab: '🔬',
    office: '🏢',
    water: '💧',
    power: '⚡',
    other: '📌'
  };
  el.textContent = icons[poi.type] || '📌';
  
  const typeLabels = {
    warehouse: 'Magazzino',
    lab: 'Laboratorio',
    office: 'Ufficio',
    water: 'Punto Acqua',
    power: 'Punto Elettrico',
    other: 'Altro'
  };
  
  const popupHTML = `
    <div class="poi-popup-content">
      <div class="poi-popup-title">${escapeHtml(poi.name)}</div>
      <div class="poi-popup-type">${icons[poi.type]} ${typeLabels[poi.type]}</div>
      <button class="poi-popup-delete" onclick="deletePOI(${poi.id})">🗑️ Elimina</button>
    </div>
  `;
  
  const popup = new mapboxgl.Popup({
    offset: 20,
    className: 'poi-popup'
  }).setHTML(popupHTML);
  
  const marker = new mapboxgl.Marker(el)
    .setLngLat([poi.lng, poi.lat])
    .setPopup(popup)
    .addTo(map);
  
  poiMarkers.push({ marker, data: poi });
}

// ---------- PIANTAGIONE ----------
function computeAndRenderPlanting(projectName) {
  try {
    const spacing = Math.max(0.1, Number($('spacing').value));
    const margin = Math.max(0, Number($('margin').value));
    const orientation = $('orientation').value;
    const maxPoints = Math.max(100, Number($('maxPoints').value));

    const poly = toTurfPolygon(currentPath);
    if (!poly) { setError('Poligono non valido.'); return; }

    const areaTot_m2 = turf.area(poly);
    $('areaTot').textContent = `${fmt(areaTot_m2)} m² (${fmt(areaTot_m2/10000)} ha)`;

    let work = margin > 0 ? turf.buffer(poly, -margin, { units: 'meters', steps: 16 }) : poly;
    if (!work || (work.geometry.type !== 'Polygon' && work.geometry.type !== 'MultiPolygon')) {
      setWarn('Margine troppo grande: area utile nulla. Riduci il margine.');
      setGeoJSON(workSourceId, emptyPolygonFeature());
      $('metricValue').textContent = '0';
      $('pointCount').textContent = '0';
      clearPointOverlay();
      return;
    }

    if (work.geometry.type === 'MultiPolygon') {
      let biggest = null, maxA = 0;
      turf.flatten(work).features.forEach(f => {
        const a = turf.area(f);
        if (a > maxA) { maxA = a; biggest = f; }
      });
      work = biggest || turf.polygon([]);
    }

    const areaWork_m2 = turf.area(work);
    $('metricValue').textContent = `${fmt(areaWork_m2)} m²`;

    const centroid = turf.centroid(work);
    let thetaDeg = 0;
    if (orientation === 'edge' && currentPath.length >= 2) {
      const p1 = currentPath[0], p2 = currentPath[1];
      thetaDeg = turf.bearing([p1.lng, p1.lat], [p2.lng, p2.lat]);
    } else {
      thetaDeg = 0;
    }

    const workRot = turf.transformRotate(work, -thetaDeg, { pivot: centroid });

    const bbox = turf.bbox(workRot);
    let grid = turf.pointGrid(bbox, spacing, { units: 'meters' });

    const bboxWidth = turf.distance([bbox[0], bbox[1]], [bbox[2], bbox[1]], {units:'meters'});
    const bboxHeight = turf.distance([bbox[0], bbox[1]], [bbox[0], bbox[3]], {units:'meters'});
    const bboxAreaApprox = bboxWidth * bboxHeight;
    const ballpark = bboxAreaApprox / (spacing*spacing);
    if (ballpark > maxPoints * 2) {
      const factor = Math.sqrt(ballpark / (maxPoints * 1.2));
      const newSpacing = spacing * factor;
      grid = turf.pointGrid(bbox, newSpacing, { units: 'meters' });
      setWarn(`Molti punti: spacing adattato ≈ ${fmt(newSpacing)} m per performance.`);
    } else {
      setStatus('Griglia generata.');
    }

    const inside = turf.pointsWithinPolygon(grid, workRot);
    const ptsBack = turf.transformRotate(inside, thetaDeg, { pivot: centroid });

    renderPolygons(poly, work);
    renderPoints(ptsBack);

    $('pointCount').textContent = fmt(ptsBack.features.length);
    setStatus(`Piantagione completata: ${ptsBack.features.length} punti.`);
    
    // Salva attività nel log
    if (projectName) {
      saveActivity(projectName, ptsBack.features.length, 'planting');
    }
  } catch (e) {
    console.error(e);
    setError('Errore nel calcolo (piantagione). Controlla i dati inseriti.');
  }
}

// ---------- RECINZIONE ----------
function computeAndRenderFence(projectName) {
  try {
    const spacing = Math.max(0.1, Number($('fenceSpacing').value));
    const includeCorners = $('fenceIncludeCorners').value === 'yes';

    const poly = toTurfPolygon(currentPath);
    if (!poly) { setError('Poligono non valido.'); return; }

    const areaTot_m2 = turf.area(poly);
    $('areaTot').textContent = `${fmt(areaTot_m2)} m² (${fmt(areaTot_m2/10000)} ha)`;

    const polyLine = turf.polygonToLine(poly);
    const perim_m = turf.length(polyLine, { units: 'kilometers' }) * 1000;
    $('metricValue').textContent = `${fmt(perim_m)} m`;

    const ring = poly.geometry.coordinates[0];
    let coords = [];
    for (let i = 0; i < ring.length - 1; i++) {
      const A = ring[i], B = ring[i+1];
      const seg = turf.lineString([A, B]);
      const segLen_m = turf.length(seg, { units: 'kilometers' }) * 1000;

      if (i === 0 && includeCorners) coords.push(A);

      for (let d = spacing; d < segLen_m - 1e-6; d += spacing) {
        const p = turf.along(seg, d / 1000, { units: 'kilometers' });
        coords.push(p.geometry.coordinates);
      }

      if (includeCorners && i < ring.length - 2) coords.push(B);
    }

    const pts = turf.featureCollection(coords.map(([lng, lat]) => turf.point([lng, lat])));

    renderPolygons(poly, null);
    renderPoints(pts);

    $('pointCount').textContent = fmt(pts.features.length);
    setStatus(`Recinzione completata: ${pts.features.length} paletti generati.`);
    
    // Salva attività nel log
    if (projectName) {
      saveActivity(projectName, pts.features.length, 'fence');
    }
  } catch (e) {
    console.error(e);
    setError('Errore nel calcolo (recinzione). Controlla i dati inseriti.');
  }
}

function renderPolygons(poly, work) {
  if (!mapReady) return;
  setGeoJSON(fieldSourceId, poly);

  if (work) {
    if (work.geometry.type === 'Polygon') {
      setGeoJSON(workSourceId, work);
    } else if (work.geometry.type === 'MultiPolygon') {
      const biggest = turf.flatten(work).features[0] || emptyPolygonFeature();
      setGeoJSON(workSourceId, biggest);
    }
  } else {
    setGeoJSON(workSourceId, emptyPolygonFeature());
  }

  const bbox = turf.bbox(poly);
  map.fitBounds([[bbox[0], bbox[1]], [bbox[2], bbox[3]]], { padding: 30, maxZoom: 19 });
}

function renderPoints(fcPoints) {
  const fresh = [];
  for (const f of fcPoints.features) {
    const [lng, lat] = f.geometry.coordinates;
    fresh.push({ lat, lng, planted: false, key: pointKey(lat, lng) });
  }
  mergePlantedState(fresh, lastPoints);
  lastPoints = fresh;
  updatePointSourceFromLastPoints();
  promptedKeys.clear();
  hideConfirm();
  $('pointCount').textContent = fmt(lastPoints.length);
}

function exportCSV(points, filename) {
  const header = 'lat,lng,planted\n';
  const rows = points.map(p => `${p.lat},${p.lng},${p.planted ? 1 : 0}`).join('\n');
  const blob = new Blob([header + rows], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename || 'punti.csv';
  a.click();
  URL.revokeObjectURL(url);
}

// ---------- GPS: Browser o Serial ----------
function getGpsManager() {
  if (!gpsManager) {
    gpsManager = new GpsManager();
    gpsManager.addEventListener('started', () => {
      $('btnGPS').textContent = 'Ferma GPS';
      $('gpsStatus').textContent = 'GPS: seriale';
      $('btnFollow').disabled = false;
    });
    gpsManager.addEventListener('stopped', () => {
      $('gpsStatus').textContent = 'GPS: inattivo';
      $('btnGPS').textContent = 'Avvia GPS';
      $('btnFollow').disabled = true;
    });
    gpsManager.addEventListener('status', (ev) => { $('gpsStatus').textContent = ev.detail; });
    gpsManager.addEventListener('error', (ev) => {
      setError('GPS errore: ' + (ev.detail || ''));
      stopAllGPS();
    });
    gpsManager.addEventListener('position', (ev) => {
      const { latlng, accuracy, alt, source } = ev.detail || {};
      if (!latlng) return;
      $('gpsStatus').textContent = source === 'ubx' ? 'GPS: seriale (UBX)' : 'GPS: seriale';
      applyPosition(latlng, accuracy, alt);
    });
  }
  return gpsManager;
}

function toggleGPS() {
  const mgr = getGpsManager();
  if (watchId != null || mgr.isRunning()) {
    stopAllGPS();
    return;
  }
  try { if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)(); } catch(e) {}
  if (!mgr.supportsSerial()) {
    setError('Web Serial non disponibile. Apri via https:// o http://localhost con Chrome/Edge.');
    return;
  }
  mgr.startSerial().catch(err => {
    if (err && err.name === 'NotFoundError') {
      setWarn('Nessuna porta selezionata. GPS non avviato.');
    } else {
      setError('Errore porta seriale: ' + (err?.message || String(err)));
    }
  });
}

function stopAllGPS(){
  if (watchId != null) {
    navigator.geolocation.clearWatch(watchId);
    watchId = null;
  }
  if (gpsManager) gpsManager.stopSerial();

  followPos = false;
  $('btnFollow').disabled = true;
  $('btnFollow').textContent = 'Segui posizione';
  $('btnGPS').textContent = 'Avvia GPS';
  $('gpsStatus').textContent = 'GPS: inattivo';
  $('gpsInfo').textContent = '—';
  if (userMarker) { userMarker.remove(); userMarker = null; }
  setGeoJSON(userAccuracySourceId, emptyPolygonFeature());
  hideProximityAlert();
  if (proximityCheckTimeout) {
    clearTimeout(proximityCheckTimeout);
    proximityCheckTimeout = null;
  }
}

// ===== Geolocalizzazione browser (se vuoi provarla manualmente) =====
function startBrowserGPS(){
  if (!('geolocation' in navigator)) {
    setError('Geolocalizzazione non supportata dal browser.');
    return;
  }
  $('btnGPS').textContent = 'Ferma GPS';
  $('gpsStatus').textContent = 'GPS: browser';
  watchId = navigator.geolocation.watchPosition(
    (pos) => {
      const { latitude, longitude, accuracy } = pos.coords;
      applyPosition({ lat: latitude, lng: longitude }, accuracy || 10);
    },
    (err) => {
      setError('GPS errore: ' + err.message + (location.protocol !== 'https:' ? ' (usa HTTPS per sbloccare la geolocalizzazione)' : ''));
      stopAllGPS();
    },
    { enableHighAccuracy: true, maximumAge: 1000, timeout: 15000 }
  );
  $('btnFollow').disabled = false;
}

// ======== NTRIP: GGA builder e invio al bridge ========
function toNmeaDM(value, isLat) {
  const sign = value >= 0 ? 1 : -1;
  const v = Math.abs(value);
  const deg = Math.floor(v);
  const min = (v - deg) * 60;
  const dd = isLat ? String(deg).padStart(2, '0') : String(deg).padStart(3, '0');
  return { dm: `${dd}${min.toFixed(4).padStart(7,'0')}`, hemi: isLat ? (sign>=0?'N':'S') : (sign>=0?'E':'W') };
}
function nmeaChecksum(sentenceNoDollar) {
  let c = 0; for (let i=0; i<sentenceNoDollar.length; i++) c ^= sentenceNoDollar.charCodeAt(i);
  return c.toString(16).toUpperCase().padStart(2, '0');
}
function buildGGA(lat, lon, alt=0) {
  const t = new Date();
  const hh = String(t.getUTCHours()).padStart(2,'0');
  const mm = String(t.getUTCMinutes()).padStart(2,'0');
  const ss = String(t.getUTCSeconds()).padStart(2,'0');
  const time = `${hh}${mm}${ss}`;
  const la = toNmeaDM(lat, true);
  const lo = toNmeaDM(lon, false);
  const fixQ = 1;      // qualità generica
  const sats = 12;
  const hdop = 1.0;
  const geoid = 0.0;
  const core = `GPGGA,${time},${la.dm},${la.hemi},${lo.dm},${lo.hemi},${fixQ},${sats},${hdop.toFixed(1)},${alt.toFixed(1)},M,${geoid.toFixed(1)},M,,`;
  const cs = nmeaChecksum(core);
  return `$${core}*${cs}`;
}
function sendGGAtoBridge(lat, lng, alt=0) {
  if (!wsNtrip || wsNtrip.readyState !== 1) return;
  const now = Date.now();
  if (now - lastGgaAt < 5000) return; // max 1/5s
  lastGgaAt = now;
  const gga = buildGGA(lat, lng, alt);
  try { wsNtrip.send(JSON.stringify({ type: 'gga', sentence: gga })); } catch(_){}
}

// Applica aggiornamento posizione
function applyPosition(latlng, accuracy, alt = 0){
  if (!userMarker) {
    const el = document.createElement('div');
    el.style.width = '12px';
    el.style.height = '12px';
    el.style.borderRadius = '6px';
    el.style.background = '#56d364';
    el.style.border = '2px solid #0b1020';
    userMarker = new mapboxgl.Marker(el).setLngLat([latlng.lng, latlng.lat]).addTo(map);
  } else {
    userMarker.setLngLat([latlng.lng, latlng.lat]);
  }

  const acc = Math.max(accuracy || 10, 0.5);
  const accPoly = turf.circle([latlng.lng, latlng.lat], acc, { steps: 32, units: 'meters' });
  setGeoJSON(userAccuracySourceId, accPoly);

  // Invio GGA al caster (via bridge) usando alt se disponibile
  const safeAlt = (alt != null && isFinite(alt)) ? alt : 0;
  sendGGAtoBridge(latlng.lat, latlng.lng, safeAlt);

  $('gpsInfo').textContent = `Lat: ${latlng.lat.toFixed(6)}  Lng: ${latlng.lng.toFixed(6)}  ±${Math.round(accuracy || 10)} m`;
  if (followPos) map.easeTo({ center: [latlng.lng, latlng.lat], duration: 500 });

  checkProximity(latlng, accuracy);
}

function checkProximity(latlng, accuracy = 0) {
  if (!lastPoints.length) {
    hideProximityAlert();
    return;
  }

  // Debounce: cancella il timeout precedente
  if (proximityCheckTimeout) {
    clearTimeout(proximityCheckTimeout);
    proximityCheckTimeout = null;
  }

  // Calcola la distanza dal punto più vicino non piantato
  const here = turf.point([latlng.lng, latlng.lat]);
  let nearest = null;
  let nearestDist = Infinity;
  
  for (const p of lastPoints) {
    if (p.planted) continue;
    const d = turf.distance(here, turf.point([p.lng, p.lat]), { units: 'meters' });
    if (d < nearestDist) {
      nearestDist = d;
      nearest = p;
    }
  }

  // Se non c'è un punto vicino o è troppo lontano, nascondi la notifica
  if (!nearest || nearestDist > PROXIMITY_THRESHOLD) {
    // Debounce: aspetta prima di nascondere per evitare sfarfallamento
    proximityCheckTimeout = setTimeout(() => {
      // Verifica di nuovo la distanza prima di nascondere
      const hereNow = turf.point([latlng.lng, latlng.lat]);
      let stillNear = false;
      for (const p of lastPoints) {
        if (p.planted || p.key !== currentProximityPoint) continue;
        const d = turf.distance(hereNow, turf.point([p.lng, p.lat]), { units: 'meters' });
        if (d <= PROXIMITY_THRESHOLD) {
          stillNear = true;
          break;
        }
      }
      if (!stillNear && currentProximityPoint) {
        hideProximityAlert();
        promptedKeys.delete(currentProximityPoint);
      }
      proximityCheckTimeout = null;
    }, PROXIMITY_DEBOUNCE_MS);
    return;
  }

  // Se siamo già dentro la soglia e abbiamo già mostrato la notifica per questo punto, non fare nulla
  if (currentProximityPoint === nearest.key) {
    return; // Notifica già visibile per questo punto
  }

  // Se abbiamo già richiesto conferma per questo punto, non mostrare di nuovo
  if (promptedKeys.has(nearest.key)) {
    return;
  }

  // Debounce: aspetta prima di mostrare per evitare sfarfallamento
  proximityCheckTimeout = setTimeout(() => {
    // Verifica di nuovo che siamo ancora vicini
    const hereNow = turf.point([latlng.lng, latlng.lat]);
    const dNow = turf.distance(hereNow, turf.point([nearest.lng, nearest.lat]), { units: 'meters' });
    
    if (dNow <= PROXIMITY_THRESHOLD && !nearest.planted && !promptedKeys.has(nearest.key)) {
      promptedKeys.add(nearest.key);
      showProximityAlert(nearest.key, dNow);
    }
    proximityCheckTimeout = null;
  }, PROXIMITY_DEBOUNCE_MS);
}

// ======== NTRIP: connessione al bridge e inoltro RTCM → seriale ========
function connectNTRIP() {
  const mgr = getGpsManager();
  const bridgeURL = $('ntripBridge').value.trim() || 'ws://localhost:8081';  
  const host = $('ntripHost').value.trim();
  const port = Number($('ntripPort').value) || 2101;
  const mount = $('ntripMount').value.trim();
  const user = $('ntripUser').value;
  const pass = $('ntripPass').value;
  const ssl  = $('ntripSSL').value === 'yes';

  if (!host || !mount) { $('ntripInfo').textContent = 'Compila host e mountpoint.'; return; }
  if (!mgr.hasSerialWriter()) { $('ntripInfo').textContent = 'Avvia prima il GPS seriale (porta) per ricevere RTCM.'; return; }

  wsNtrip = new WebSocket(bridgeURL);
  wsNtrip.binaryType = 'arraybuffer';

  wsNtrip.onopen = () => {
    $('ntripInfo').textContent = 'Bridge connesso: contatto il caster…';
    $('btnNtrip').disabled = true; $('btnNtripDis').disabled = false;
    wsNtrip.send(JSON.stringify({ type:'connect', host, port, mountpoint:mount, user, password:pass, ssl }));
  };
  wsNtrip.onmessage = (ev) => {
    if (ev.data instanceof ArrayBuffer) {
      // Bytes RTCM → modulo GNSS
      const bytes = new Uint8Array(ev.data);
      if (mgr.hasSerialWriter()) mgr.sendBytes(bytes).catch(()=>{});
    } else {
      try {
        const obj = JSON.parse(ev.data);
        if (obj.type === 'status') $('ntripInfo').textContent = `NTRIP: ${obj.message}`;
        if (obj.type === 'error')  $('ntripInfo').textContent = `NTRIP ERRORE: ${obj.message}`;
      } catch(_){}
    }
  };
  wsNtrip.onclose = (event) => {
    console.log('NTRIP WebSocket closed:', event.code, event.reason);
    $('ntripInfo').textContent = `NTRIP disconnesso${event.code !== 1000 ? ' (codice: ' + event.code + ')' : ''}`;
    $('btnNtrip').disabled = false; $('btnNtripDis').disabled = true;
  };
  wsNtrip.onerror = (err) => { 
    console.error('NTRIP WebSocket error:', err);
    $('ntripInfo').textContent = 'Errore WebSocket bridge. Verifica che il server sia in esecuzione.';
  };
}

function disconnectNTRIP() {
  if (wsNtrip && wsNtrip.readyState <= 1) {
    try { wsNtrip.send(JSON.stringify({ type:'disconnect' })); } catch(_){}
    try { wsNtrip.close(); } catch(_){}
  }
  wsNtrip = null;
  $('btnNtrip').disabled = false; $('btnNtripDis').disabled = true;
}

document.addEventListener('DOMContentLoaded', initMap);
