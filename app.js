// Mini Editor + Consola (cliente puro)
// Requisitos clave: solo .html .css .js, tamaño <= 500KB, Monaco con autocompletado básico,
// árbol de archivos, tabs, ejecución en iframe sandbox y captura de console via postMessage.

;(function(){
  const MAX_FILE_SIZE = 500 * 1024; // 500KB
  let savedSidebar = null;
  let savedConsole = null;
  let savedSplit = null;
  try {
    savedSidebar = parseInt(localStorage.getItem('mini_layout_sidebar') || '0', 10);
  } catch(e) { savedSidebar = null; }
  try {
    savedConsole = parseInt(localStorage.getItem('mini_layout_console') || '0', 10);
  } catch(e) { savedConsole = null; }
  try {
    savedSplit = parseFloat(localStorage.getItem('mini_layout_split') || '0');
  } catch(e) { savedSplit = null; }

  const ALLOWED_EXT = [".html", ".css", ".js"];

  // Estado simple en memoria
  const state = {
    files: new Map(), // filename -> { name, ext, content }
    openTabs: [],     // [filename]
    activeFile: null,
    editor: null,
    models: new Map(), // filename -> monaco.editor.ITextModel
    themeCache: new Map(), // themeName -> loaded(true)
    consoleFilter: 'all', // all|info|warn|error
    autoRun: false,
    runDebounce: null,
    folders: new Set(), // rutas de carpetas 'carpeta/sub'
    collapsed: new Set(), // rutas de carpetas colapsadas
    confirmOnRun: true,
    consoleFontSize: 13,
    viewMode: 'editor',
    sidebarWidth: (Number.isFinite(savedSidebar) && savedSidebar > 0) ? savedSidebar : null,
    consoleHeight: (Number.isFinite(savedConsole) && savedConsole > 0) ? savedConsole : null,
    splitRatio: (Number.isFinite(savedSplit) && savedSplit > 0) ? Math.min(Math.max(savedSplit, 0.2), 0.8) : 0.5,
    statusMessageTimer: null,
  };

  // Elementos UI
  const el = {
    fileTree: document.getElementById('fileTree'),
    sidebar: document.querySelector('.sidebar'),
    fileUpload: document.getElementById('fileUpload'),
    btnNew: document.getElementById('btnNew'),
    btnUpload: document.getElementById('btnUpload'),
    tabs: document.getElementById('tabs'),
    tabsFiles: document.getElementById('tabsFiles'),
    btnShowEditor: document.getElementById('btnShowEditor'),
    btnShowPreview: document.getElementById('btnShowPreview'),
    btnSplitView: document.getElementById('btnSplitView'),
    workspace: document.getElementById('workspace'),
    mainPanels: document.getElementById('mainPanels'),
    editor: document.getElementById('editor'),
    preview: document.getElementById('preview'),
    splitHandle: document.getElementById('splitHandle'),
    console: document.getElementById('console'),
    consoleOutput: document.getElementById('consoleOutput'),
    btnClearConsole: document.getElementById('btnClearConsole'),
    entrySelect: document.getElementById('entrySelect'),
    btnRun: document.getElementById('btnRun'),
    btnSave: document.getElementById('btnSave'),
    themeMenuTrigger: document.getElementById('themeMenuTrigger'),
    themeMenu: document.getElementById('themeMenu'),
    themePreview: document.getElementById('themePreview'),
    // accent menu
    accentMenuTrigger: document.getElementById('accentMenuTrigger'),
    accentMenu: document.getElementById('accentMenu'),
    toast: document.getElementById('toast'),
    btnConsoleZoomIn: document.getElementById('btnConsoleZoomIn'),
    btnConsoleZoomOut: document.getElementById('btnConsoleZoomOut'),
    btnConsoleZoomReset: document.getElementById('btnConsoleZoomReset'),
    // findbar
    findbar: document.getElementById('findbar'),
    findInput: document.getElementById('findInput'),
    replaceInput: document.getElementById('replaceInput'),
    btnFindPrev: document.getElementById('btnFindPrev'),
    btnFindNext: document.getElementById('btnFindNext'),
    btnReplace: document.getElementById('btnReplace'),
    btnReplaceAll: document.getElementById('btnReplaceAll'),
    btnFindClose: document.getElementById('btnFindClose'),
    // console filters
    btnFilterAll: document.getElementById('btnFilterAll'),
    btnFilterInfo: document.getElementById('btnFilterInfo'),
    btnFilterWarn: document.getElementById('btnFilterWarn'),
    btnFilterError: document.getElementById('btnFilterError'),
    // Auto run & ZIP
    btnAutoRun: document.getElementById('btnAutoRun'),
    btnImportZip: document.getElementById('btnImportZip'),
    btnExportZip: document.getElementById('btnExportZip'),
    zipUpload: document.getElementById('zipUpload'),
    dividerVert: document.getElementById('dividerVert'),
    dividerHoriz: document.getElementById('dividerHoriz'),
    // sidebar header
    sidebarMoreTrigger: document.getElementById('sidebarMoreTrigger'),
    sidebarMore: document.getElementById('sidebarMore'),
    // quick input
    qi: document.getElementById('quickInput'),
    qiTitle: document.getElementById('qiTitle'),
    qiSubtitle: document.getElementById('qiSubtitle'),
    qiInput: document.getElementById('qiInput'),
    qiOk: document.getElementById('qiOk'),
    qiCancel: document.getElementById('qiCancel'),
    statusbar: document.getElementById('statusbar'),
    statusFile: document.getElementById('statusFile'),
    statusFileText: document.getElementById('statusFileText'),
    statusCursor: document.getElementById('statusCursor'),
    statusSize: document.getElementById('statusSize'),
    statusAuto: document.getElementById('statusAuto'),
    statusMessage: document.getElementById('statusMessage'),
  };

  const rootStyle = document.documentElement.style;

  // ===== IndexedDB simple (fallback robusto) =====
  const idb = { db: null };
  function idbOpen(){
    return new Promise((resolve)=>{
      try{
        const req = indexedDB.open('mini_editor_db', 1);
        req.onupgradeneeded = ()=>{
          const db = req.result;
          if(!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
        };
        req.onsuccess = ()=>{ idb.db = req.result; resolve(true); };
        req.onerror = ()=> resolve(false);
      }catch(e){ resolve(false); }
    });
  // Guardado manual inmediato
  el.btnSave?.addEventListener('click', async ()=>{
    syncModelsToState();
    await persistProject();
    showToast('Proyecto guardado');
  });
  }

  function syncModelsToState(){
    // Copia el contenido de los modelos de Monaco a state.files antes de persistir
    try{
      for(const name of state.files.keys()){
        const model = state.models.get(name);
        if(model){ state.files.get(name).content = model.getValue(); }
      }
    }catch(e){ /* no-op */ }
  }
  // Abrir de inmediato para que los primeros guardados no fallen
  const idbReady = idbOpen();
  function idbGet(key){
    return new Promise((resolve)=>{
      if(!idb.db) return resolve(undefined);
      try{
        const tx = idb.db.transaction('kv','readonly');
        const store = tx.objectStore('kv');
        const rq = store.get(key);
        rq.onsuccess = ()=> resolve(rq.result);
        rq.onerror = ()=> resolve(undefined);
      }catch(e){ resolve(undefined); }
    });
  }
  function idbSet(key, value){
    return new Promise((resolve)=>{
      if(!idb.db) return resolve(false);
      try{
        const tx = idb.db.transaction('kv','readwrite');
        const store = tx.objectStore('kv');
        store.put(value, key);
        tx.oncomplete = ()=> resolve(true);
        tx.onerror = ()=> resolve(false);
      }catch(e){ resolve(false); }
    });
  }

  function setCssVar(name, value){
    if(!rootStyle) return;
    rootStyle.setProperty(name, value);
  }

  function applyAccent(color){
    if(!color) return;
    setCssVar('--accent', color);
    try{ localStorage.setItem('mini_ui_accent', color); }catch(e){}
  }

  function formatBytes(bytes){
    if(!Number.isFinite(bytes) || bytes <= 0) return '0 B';
    if(bytes < 1024) return `${bytes} B`;
    if(bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
  }

  function applySplitRatio(ratio){
    const base = typeof ratio === 'number' ? ratio : state.splitRatio;
    const clamped = Math.min(Math.max(base, 0.2), 0.8);
    state.splitRatio = clamped;
    setCssVar('--split-editor', `${(clamped * 100).toFixed(1)}%`);
    setCssVar('--split-preview', `${((1 - clamped) * 100).toFixed(1)}%`);
  }

  function applyLayoutPreferences(){
    if(Number.isFinite(state.sidebarWidth) && state.sidebarWidth){
      setCssVar('--sidebar-width', `${state.sidebarWidth}px`);
    }
    if(Number.isFinite(state.consoleHeight) && state.consoleHeight){
      setCssVar('--console-height', `${state.consoleHeight}px`);
    }
    applySplitRatio(state.splitRatio);
    if(el.workspace){
      el.workspace.setAttribute('data-mode', state.viewMode || 'editor');
    }
  }

  function updateStatusFile(){
    if(!el.statusFileText) return;
    el.statusFileText.textContent = state.activeFile || 'Sin archivo';
  }

  function updateStatusCursor(){
    if(!el.statusCursor) return;
    const pos = state.editor?.getPosition();
    el.statusCursor.textContent = pos ? `Ln ${pos.lineNumber}, Col ${pos.column}` : 'Ln -, Col -';
  }

  function updateStatusSize(){
    if(!el.statusSize) return;
    if(!state.activeFile){
      el.statusSize.textContent = '0 B';
      return;
    }
    const content = getCurrentContent(state.activeFile);
    const bytes = typeof content === 'string' ? new TextEncoder().encode(content).length : 0;
    el.statusSize.textContent = formatBytes(bytes);
  }

  function updateStatusAuto(){
    if(!el.statusAuto) return;
    el.statusAuto.textContent = state.autoRun ? 'Auto-Run ON' : 'Auto-Run OFF';
  }

  function updateStatusBar(){
    updateStatusFile();
    updateStatusCursor();
    updateStatusSize();
    updateStatusAuto();
  }

  function setStatusMessage(message, opts = {}){
    if(!el.statusMessage) return;
    el.statusMessage.textContent = message || '';
    if(state.statusMessageTimer){
      clearTimeout(state.statusMessageTimer);
      state.statusMessageTimer = null;
    }
    if(message && opts.timeout !== 0){
      const delay = typeof opts.timeout === 'number' ? opts.timeout : 4000;
      state.statusMessageTimer = setTimeout(()=>{
        if(el.statusMessage && el.statusMessage.textContent === message){
          el.statusMessage.textContent = '';
        }
      }, delay);
    }
  }

  function setupResizers(){
    if(el.dividerVert){
      el.dividerVert.addEventListener('pointerdown', (event)=>{
        event.preventDefault();
        const startX = event.clientX;
        const current = Number.parseInt(getComputedStyle(document.documentElement).getPropertyValue('--sidebar-width')) || (el.sidebar?.getBoundingClientRect().width ?? 260);
        const min = 180;
        const max = 520;
        document.body.classList.add('resizing-sidebar');
        const move = (ev)=>{
          const delta = ev.clientX - startX;
          let next = Math.min(Math.max(current + delta, min), max);
          state.sidebarWidth = Math.round(next);
          setCssVar('--sidebar-width', `${state.sidebarWidth}px`);
        };
        const up = ()=>{
          document.body.classList.remove('resizing-sidebar');
          window.removeEventListener('pointermove', move);
          window.removeEventListener('pointerup', up);
          try { localStorage.setItem('mini_layout_sidebar', String(state.sidebarWidth)); } catch(e){}
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up, { once: true });
      });
    }
    if(el.dividerHoriz){
      el.dividerHoriz.addEventListener('pointerdown', (event)=>{
        event.preventDefault();
        const startY = event.clientY;
        const current = Number.parseInt(getComputedStyle(document.documentElement).getPropertyValue('--console-height')) || (el.console?.getBoundingClientRect().height ?? 220);
        const workspaceRect = el.workspace?.getBoundingClientRect();
        const max = workspaceRect ? Math.max(160, workspaceRect.height - 240) : 480;
        const min = 140;
        document.body.classList.add('resizing-console');
        const move = (ev)=>{
          const delta = startY - ev.clientY;
          let next = Math.min(Math.max(current + delta, min), max);
          state.consoleHeight = Math.round(next);
          setCssVar('--console-height', `${state.consoleHeight}px`);
          state.editor?.layout();
        };
        const up = ()=>{
          document.body.classList.remove('resizing-console');
          window.removeEventListener('pointermove', move);
          window.removeEventListener('pointerup', up);
          try { localStorage.setItem('mini_layout_console', String(state.consoleHeight)); } catch(e){}
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up, { once: true });
      });
    }
    if(el.splitHandle){
      el.splitHandle.addEventListener('pointerdown', (event)=>{
        if(state.viewMode !== 'split') return;
        event.preventDefault();
        const rect = el.mainPanels?.getBoundingClientRect();
        if(!rect || rect.width <= 0) return;
        document.body.classList.add('resizing-split');
        const move = (ev)=>{
          const ratio = (ev.clientX - rect.left) / rect.width;
          const clamped = Math.min(Math.max(ratio, 0.2), 0.8);
          applySplitRatio(clamped);
          state.editor?.layout();
        };
        const up = ()=>{
          document.body.classList.remove('resizing-split');
          window.removeEventListener('pointermove', move);
          window.removeEventListener('pointerup', up);
          try { localStorage.setItem('mini_layout_split', String(state.splitRatio)); } catch(e){}
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up, { once: true });
      });
    }
  }

  applyLayoutPreferences();
  setupResizers();
  updateStatusBar();

  // Asegurar que los nodos del Quick Input existen (puede que el HTML esté después del <script>)
  function ensureQINodes(){
    if(!el.qi) el.qi = document.getElementById('quickInput');
    if(!el.qiTitle) el.qiTitle = document.getElementById('qiTitle');
    if(!el.qiSubtitle) el.qiSubtitle = document.getElementById('qiSubtitle');
    if(!el.qiInput) el.qiInput = document.getElementById('qiInput');
    if(!el.qiOk) el.qiOk = document.getElementById('qiOk');
    if(!el.qiCancel) el.qiCancel = document.getElementById('qiCancel');
    return !!el.qi;
  }

  // Forzar persistencia al salir/recargar
  function flushPersistSync(){
    try{
      // Ejecutar sincrónicamente usando localStorage backup como mínimo
      const obj = {};
      for(const [name] of state.files){ obj[name] = getCurrentContent(name); }
      localStorage.setItem('mini_project_files_backup', JSON.stringify(obj));
      localStorage.setItem('mini_project_folders_backup', JSON.stringify(Array.from(state.folders)));
    }catch(e){}
  }
  window.addEventListener('beforeunload', ()=>{
    flushPersistSync();
  });
  document.addEventListener('visibilitychange', ()=>{
    if(document.hidden){ flushPersistSync(); }
  });

  // Quick Confirm (reutiliza el mismo modal ocultando el input)
  async function qiConfirm(message='¿Continuar?', subtitle=''){
    if(!ensureQINodes()) return confirm(message);
    return new Promise((resolve)=>{
      el.qiTitle.textContent = message;
      if(el.qiSubtitle) el.qiSubtitle.textContent = subtitle || '';
      const box = el.qi.querySelector('.qi-box');
      const prevPH = el.qiInput.placeholder;
      const prevVal = el.qiInput.value;
      el.qiInput.style.display = 'none';
      el.qiOk.textContent = 'Continuar';
      el.qiCancel.textContent = 'Cancelar';

      // Mostrar
      el.qi.classList.remove('hidden');
      if(gsapAvailable()){
        window.gsap.set(el.qi, {opacity:0});
        window.gsap.to(el.qi, {opacity:1, duration:0.12, ease:'power1.out'});
        if(box){ window.gsap.fromTo(box, {opacity:0, y:16, scale:0.975}, {opacity:1, y:0, scale:1, duration:0.22, ease:'power2.out'});}        
      }
      // Restaurar zoom de consola
      const savedCz = parseInt(localStorage.getItem('mini_console_fontsize')||'0');
      if(savedCz){ state.consoleFontSize = savedCz; }
      applyConsoleZoom();
      const onOk = ()=> cleanup(true);
      const onCancel = ()=> cleanup(false);
      function onKey(e){ if(e.key==='Enter'){ e.preventDefault(); onOk(); } if(e.key==='Escape'){ e.preventDefault(); onCancel(); } }
      function onBackdrop(e){ if(e.target===el.qi) onCancel(); }
      function cleanup(ok){
        if(gsapAvailable()){
          if(box) window.gsap.to(box, {opacity:0, y:10, scale:0.985, duration:0.14, ease:'power2.in'});
          window.gsap.to(el.qi, {opacity:0, duration:0.12, ease:'power1.in', onComplete:()=> el.qi.classList.add('hidden')});
        } else el.qi.classList.add('hidden');
        // restaurar input visible y textos
        el.qiInput.style.display = '';
        el.qiInput.placeholder = prevPH;
        el.qiInput.value = prevVal;
        el.qiOk.textContent = 'Aceptar';
        el.qiCancel.textContent = 'Cancelar';
        el.qiOk.removeEventListener('click', onOk);
        el.qiCancel.removeEventListener('click', onCancel);
        el.qi.removeEventListener('click', onBackdrop);
        el.qiInput.removeEventListener('keydown', onKey);
        resolve(!!ok);
      }
      el.qiOk.addEventListener('click', onOk);
      el.qiCancel.addEventListener('click', onCancel);
      el.qi.addEventListener('click', onBackdrop);
      el.qiInput.addEventListener('keydown', onKey);
    });
  }

  // Animación de aparición para un nodo del árbol
  function animateTreeAppear(path){
    if(!gsapAvailable() || !el.fileTree) return;
    const node = el.fileTree.querySelector(`.ft-node[data-name="${CSS.escape(path)}"]`);
    if(node){
      window.gsap.fromTo(node, {opacity:0, y:6, scale:0.98}, {opacity:1, y:0, scale:1, duration:0.18, ease:'power2.out'});
    }
  }

  // Quick Input Modal (dentro del IIFE para usar 'el')
  function qiPrompt(title, placeholder, preset='', subtitle=''){
    return new Promise((resolve)=>{
      if(!ensureQINodes()) return resolve(window.prompt(title || 'Ingresar') || null);
      el.qiTitle.textContent = title || 'Ingresar';
      if(el.qiSubtitle) el.qiSubtitle.textContent = subtitle || '';
      el.qiInput.placeholder = placeholder || '';
      el.qiInput.value = preset || '';
      // Mostrar con animación (backdrop + box)
      el.qi.classList.remove('hidden');
      const box = el.qi.querySelector('.qi-box');
      if(gsapAvailable()){
        window.gsap.set(el.qi, {opacity:0});
        window.gsap.to(el.qi, {opacity:1, duration:0.12, ease:'power1.out'});
        if(box){
          window.gsap.set(box, {opacity:0, y:16, scale:0.975});
          window.gsap.to(box, {opacity:1, y:0, scale:1, duration:0.22, ease:'power2.out'});
        }
      }
      el.qiInput.focus(); el.qiInput.select();
      const onOk = ()=>{ cleanup(true); resolve(el.qiInput.value.trim() || null); };
      const onCancel = ()=>{ cleanup(false); resolve(null); };
      function onKey(e){ if(e.key==='Enter'){ e.preventDefault(); onOk(); } if(e.key==='Escape'){ e.preventDefault(); onCancel(); } }
      function onBackdrop(e){ if(e.target === el.qi) onCancel(); }
      function cleanup(ok){
        // Ocultar con animación
        const box = el.qi.querySelector('.qi-box');
        const hide = ()=> el.qi.classList.add('hidden');
        if(gsapAvailable()){
          if(box) window.gsap.to(box, {opacity:0, y:10, scale:0.985, duration:0.14, ease:'power2.in'});
          window.gsap.to(el.qi, {opacity:0, duration:0.12, ease:'power1.in', onComplete: hide});
        } else hide();
        el.qiOk.removeEventListener('click', onOk);
        el.qiCancel.removeEventListener('click', onCancel);
        el.qiInput.removeEventListener('keydown', onKey);
        el.qi.removeEventListener('click', onBackdrop);
      }
      el.qiOk.addEventListener('click', onOk);
      el.qiCancel.addEventListener('click', onCancel);
      el.qiInput.addEventListener('keydown', onKey);
      el.qi.addEventListener('click', onBackdrop);
    });
  }

  // Utilidades
  function extOf(name){
    const i = name.lastIndexOf('.');
    return i >= 0 ? name.slice(i).toLowerCase() : '';
  }
  function svgForExt(ext){
    if(ext === '.html'){
      return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 3h12l4 4v14a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zm11 1H5v16h14V8h-4V4z"></path><path d="M8.5 12.5 6 10l2.5-2.5 1.06 1.06L8.12 10l1.44 1.44-1.06 1.06zm7-5L18 10l-2.5 2.5-1.06-1.06L15.88 10l-1.44-1.44 1.06-1.06z"></path></svg>';
    }
    if(ext === '.css'){
      return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 3h12l4 4v14a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zm11 1H5v16h14V8h-4V4z"></path><path d="M9 9h6v2H9zm0 4h4v2H9z"></path></svg>';
    }
    if(ext === '.js'){
      return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 3h12l4 4v14a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zm11 1H5v16h14V8h-4V4z"></path><text x="8" y="15" font-size="7" font-family="monospace" font-weight="700">JS</text></svg>';
    }
    return '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"></circle></svg>';
  }
  function isAllowed(name){
    const e = extOf(name);
    return ALLOWED_EXT.includes(e);
  }
  function languageFor(name){
    const e = extOf(name);
    if(e === '.html') return 'html';
    if(e === '.css') return 'css';
    if(e === '.js') return 'javascript';
    return 'plaintext';
  }
  function prettierParserForLanguage(lang){
    if(lang === 'html') return 'html';
    if(lang === 'css') return 'css'; // usa plugin postcss
    if(lang === 'javascript') return 'babel';
    return null;
  }
  function log(type, msg){
    const line = document.createElement('div');
    line.className = 'log-line ' + (type==='error'?'log-error': type==='warn'?'log-warn':'log-info');
    line.dataset.type = (type==='error'?'error': type==='warn'?'warn':'info');
    line.textContent = msg;
    el.consoleOutput.appendChild(line);
    applyConsoleFilter();
    el.consoleOutput.scrollTop = el.consoleOutput.scrollHeight;
  }
  function logNode(type, node){
    node.classList.add('log-line');
    node.classList.add(type==='error'?'log-error': type==='warn'?'log-warn':'log-info');
    node.dataset.type = (type==='error'?'error': type==='warn'?'warn':'info');
    el.consoleOutput.appendChild(node);
    applyConsoleFilter();
    el.consoleOutput.scrollTop = el.consoleOutput.scrollHeight;
  }
  function gotoLocation(name, line, col=1){
    if(!state.files.has(name)) return;
    openFile(name);
    const model = state.models.get(name);
    if(!model) return;
    const position = { lineNumber: Math.max(1, parseInt(line)||1), column: Math.max(1, parseInt(col)||1) };
    state.editor.setModel(model);
    state.editor.setPosition(position);
    state.editor.revealLineInCenter(position.lineNumber);
    // Decoración temporal de highlight
    const range = new monaco.Range(position.lineNumber, 1, position.lineNumber, 1);
    const deco = state.editor.deltaDecorations([], [{ range, options: { isWholeLine: true, className: 'line-highlight-error' } }]);
    setTimeout(()=>{ try{ state.editor.deltaDecorations(deco, []); }catch(e){} }, 1200);
  }
  function parseStackForLocation(stack){
    if(!stack || typeof stack!=='string') return null;
    // Buscar coincidencias tipo ruta/archivo.ext:linea:col
    const m = stack.match(/([\w\-\/\.]+\.(?:html|css|js)):(\d+):(\d+)/);
    if(m){ return { file:m[1], line:parseInt(m[2]), col:parseInt(m[3]) }; }
    return null;
  }
  function clearConsole(){ el.consoleOutput.innerHTML=''; }
  function gsapAvailable(){ return typeof window.gsap !== 'undefined'; }
  function showToast(text){
    if(!el.toast) return;
    el.toast.textContent = text;
    el.toast.classList.remove('hidden');
    if(gsapAvailable()){
      window.gsap.killTweensOf(el.toast);
      window.gsap.fromTo(el.toast, {opacity:0, y:6}, {opacity:1, y:0, duration:0.18, ease:'power1.out'});
      window.gsap.to(el.toast, {opacity:0, y:6, delay:2.2, duration:0.2, ease:'power1.in', onComplete: ()=> el.toast.classList.add('hidden')});
    } else {
      setTimeout(()=> el.toast.classList.add('hidden'), 2400);
    }
  }

  function refreshFileTree(){
    if(!el.fileTree) return;
    el.fileTree.innerHTML = '';

    // Construir árbol a partir de carpetas + rutas de archivo
    const root = { type:'dir', name:'', path:'', children: new Map() };
    // Asegurar carpetas explícitas
    state.folders.forEach(p=> ensureDirNode(root, p));
    // Insertar archivos
    for(const [path,file] of state.files){
      ensureDirNode(root, parentPath(path));
      insertFileNode(root, path, file);
    }

    // Render recursivo
    const container = document.createDocumentFragment();
    renderDir(root, 0, container);
    el.fileTree.appendChild(container);
    refreshEntrySelect();
    updateTreeSelection();
  }

  function parentPath(path){
    const i = path.lastIndexOf('/');
    return i>0 ? path.slice(0,i) : '';
  }
  function ensureDirNode(root, dirPath){
    if(!dirPath) return root;
    const parts = dirPath.split('/');
    let node = root; let current = '';
    for(const part of parts){
      current = current ? current + '/' + part : part;
      if(!node.children.has(part)){
        node.children.set(part, { type:'dir', name: part, path: current, children: new Map() });
      }
      node = node.children.get(part);
    }
    return node;
  }
  function insertFileNode(root, filePath, file){
    const dir = ensureDirNode(root, parentPath(filePath));
    const base = filePath.split('/').pop();
    dir.children.set(base, { type:'file', name: base, path: filePath, file });
  }
  function renderDir(node, depth, container){
    // no mostrar el nodo raíz (path '')
    if(node.path){
      const row = document.createElement('div');
      row.className = 'ft-node ft-dir' + (state.collapsed.has(node.path)?' collapsed':'');
      row.dataset.name = node.path;
      // indent
      for(let i=0;i<depth;i++){ const s=document.createElement('span'); s.className='ft-indent'; row.appendChild(s); }
      const chev = document.createElement('span'); chev.className='ft-chevron'; chev.textContent = state.collapsed.has(node.path)? '▸':'▾';
      const icon = document.createElement('span'); icon.className='ft-icon'; icon.innerHTML = '<i class="ri-folder-2-line"></i>';
      const label = document.createElement('div'); label.className='ft-label'; label.textContent = node.name;
      row.append(chev, icon, label);
      row.onclick = ()=>{ toggleFolder(node.path); };
      // Permitir arrastrar carpetas
      row.draggable = true;
      row.ondragstart = (e)=>{
        e.dataTransfer.setData('text/plain', node.path);
        e.dataTransfer.setData('application/x-ft-type', 'dir');
      };
      // DnD target (permitir drop sobre carpetas)
      row.ondragover = (e)=>{ e.preventDefault(); };
      row.ondrop = (e)=>{
        e.preventDefault();
        const srcType = e.dataTransfer.getData('application/x-ft-type');
        const srcPath = e.dataTransfer.getData('text/plain');
        if(!srcPath) return;
        if(srcType==='file') moveFile(srcPath, node.path);
        else if(srcType==='dir') moveFolder(srcPath, node.path);
      };
      container.appendChild(row);
    }
    if(state.collapsed.has(node.path||'')) return;
    // hijos: dirs primero, luego files
    const children = Array.from(node.children.values());
    const dirs = children.filter(n=>n.type==='dir').sort((a,b)=>a.name.localeCompare(b.name));
    const files = children.filter(n=>n.type==='file').sort((a,b)=>a.name.localeCompare(b.name));
    for(const d of dirs){ renderDir(d, depth + (node.path?1:0), container); }
    for(const f of files){ renderFile(f, depth + (node.path?1:0), container); }
  }
  let lastTreeTargetPath = null;
  function renderFile(node, depth, container){
    const f = node.file;
    const row = document.createElement('div');
    row.className = 'ft-node ft-file ' + (f.ext.replace('.',''));
    row.dataset.name = node.path;
    for(let i=0;i<depth;i++){ const s=document.createElement('span'); s.className='ft-indent'; row.appendChild(s); }
    const chev = document.createElement('span'); chev.className='ft-chevron'; chev.textContent = '';
    const icon = document.createElement('span'); icon.className='ft-icon'; icon.innerHTML = svgForExt(f.ext);
    const label = document.createElement('div'); label.className='ft-label'; label.textContent = node.name;
    const badge = document.createElement('span');
    const extKey = f.ext.replace('.', '').toLowerCase();
    badge.className = 'ft-badge'; badge.textContent = extKey.toUpperCase();
    row.append(chev, icon, label, badge);
    row.onclick = ()=>{ lastTreeTargetPath = node.path; openFile(node.path); if(gsapAvailable()){ window.gsap.fromTo(row, {scale:1, backgroundColor:'rgba(78,161,255,0.10)'}, {scale:1.01, duration:0.08, yoyo:true, repeat:1, ease:'power1.out', onComplete:()=>{ row.style.backgroundColor=''; }}); } };
    row.draggable = true;
    row.ondragstart = (e)=>{
      e.dataTransfer.setData('text/plain', node.path);
      e.dataTransfer.setData('application/x-ft-type', 'file');
    };
    row.oncontextmenu = (e)=>{ e.preventDefault(); lastTreeTargetPath = node.path; showContextMenu(e.clientX, e.clientY, node.path); };
    container.appendChild(row);
  }
  function toggleFolder(path){
    const wasCollapsed = state.collapsed.has(path);
    // Animar chevron y sección antes/después
    const row = el.fileTree?.querySelector(`.ft-node.ft-dir[data-name="${CSS.escape(path)}"]`);
    if(gsapAvailable() && row){
      const chev = row.querySelector('.ft-chevron');
      if(chev){
        // rotación suave
        window.gsap.to(chev, {rotate: wasCollapsed? 0 : -90, duration:0.12, ease:'power1.out'});
      }
      if(!wasCollapsed){
        // Estamos colapsando: desvanecer hijos existentes antes del refresh
        const kids = el.fileTree.querySelectorAll(`.ft-node[data-name^="${CSS.escape(path)}/"]`);
        window.gsap.to(kids, {opacity:0, y: -4, duration:0.10, stagger:0.01, ease:'power1.in'});
      }
    }
    if(state.collapsed.has(path)) state.collapsed.delete(path); else state.collapsed.add(path);
    refreshFileTree();
    // Si expandimos, animar nuevos hijos
    if(gsapAvailable() && wasCollapsed){
      const kids = el.fileTree?.querySelectorAll(`.ft-node[data-name^="${CSS.escape(path)}/"]`);
      if(kids && kids.length){
        window.gsap.fromTo(kids, {opacity:0, y:6}, {opacity:1, y:0, duration:0.14, stagger:0.01, ease:'power1.out'});
      }
    }
    try{ localStorage.setItem('mini_project_collapsed', JSON.stringify(Array.from(state.collapsed))); }catch(e){}
  }

  function refreshEntrySelect(){
    const htmlFiles = Array.from(state.files.values()).filter(f=>f.ext==='.html');
    const current = el.entrySelect.value;
    el.entrySelect.innerHTML = '';
    htmlFiles.forEach(f=>{
      const opt = document.createElement('option');
      opt.value = f.name; opt.textContent = f.name;
      el.entrySelect.appendChild(opt);
    });
    if (htmlFiles.length){
      el.entrySelect.value = htmlFiles.some(f=>f.name===current) ? current : htmlFiles[0].name;
    }
  }

  function refreshTabs(){
    if (el.tabsFiles) el.tabsFiles.innerHTML = '';
    state.openTabs.forEach(name=>{
      const tab = document.createElement('div');
      tab.className = 'tab' + (state.activeFile===name?' active':'');
      tab.textContent = name;
      tab.onclick = ()=> setActiveFile(name);
      if (el.tabsFiles) el.tabsFiles.appendChild(tab);
    });

    // Animación sutil de tabs
    if(gsapAvailable()){
      const tabs = el.tabsFiles?.children || [];
      window.gsap.fromTo(tabs, {opacity:0, y:2}, {opacity:1, y:0, duration:0.16, stagger:0.02, ease:'power1.out'});
    }
  }

  function createMonacoModel(name, content){
    const model = monaco.editor.createModel(content, languageFor(name));
    state.models.set(name, model);
    return model;
  }

  function setActiveFile(name){
    if(!state.files.has(name)) return;
    state.activeFile = name;
    const model = state.models.get(name) || createMonacoModel(name, state.files.get(name).content);
    state.editor.setModel(model);
    refreshTabs();
    // Persistir archivo activo
    try{ localStorage.setItem('mini_active_file', name); }catch(e){}
    updateStatusBar();
  }

  function openFile(name){
    if(!state.openTabs.includes(name)) state.openTabs.push(name);
    setActiveFile(name);
    persistOpenTabs();
  }

  function addOrUpdateFile(name, content){
    if(!isAllowed(name)){
      log('error', `Archivo no permitido: ${name}. Solo .html, .css, .js`);
      return false;
    }
    if(typeof content !== 'string') content = '';
    const ext = extOf(name);
    state.files.set(name, {name, ext, content});
    if(state.activeFile === name){
      updateStatusSize();
    }
    // Sync model si existe
    if(state.models.has(name)){
      const m = state.models.get(name);
      if (m.getValue() !== content) m.setValue(content);
    }
    refreshFileTree();
    showToast(`Archivo guardado: ${name}`);
    persistProject();
    try{ flushPersistSync(); }catch(e){}
    return true;
  }

  function removeFile(name){
    if(!state.files.has(name)) return;
    state.files.delete(name);
    const i = state.openTabs.indexOf(name);
    if(i>=0) state.openTabs.splice(i,1);
    if(state.models.has(name)){
      state.models.get(name).dispose();
      state.models.delete(name);
    }
    if(state.activeFile===name){
      state.activeFile = state.openTabs[state.openTabs.length-1] || null;
      if(state.activeFile){
        state.editor.setModel(state.models.get(state.activeFile));
      }else{
        state.editor.setModel(null);
      }
    }
    refreshTabs();
    refreshFileTree();
    updateStatusBar();
    showToast(`Archivo eliminado: ${name}`);
    persistProject();
  }

  function renameFile(oldName, newName){
    if(!state.files.has(oldName)) return false;
    if(!isAllowed(newName)){
      log('error', `Nombre nuevo inválido: ${newName}`);
      return false;
    }
    if(state.files.has(newName)){
      log('error', `Ya existe: ${newName}`);
      return false;
    }
    const file = state.files.get(oldName);
    state.files.delete(oldName);
    const ext = extOf(newName);
    state.files.set(newName, {name:newName, ext, content:file.content});
    // Model
    const m = state.models.get(oldName);
    if(m){
      state.models.delete(oldName);
      m.dispose();
      const newModel = createMonacoModel(newName, file.content);
      if(state.activeFile===oldName) state.editor.setModel(newModel);
    }
    // Tabs
    const idx = state.openTabs.indexOf(oldName);
    if(idx>=0) state.openTabs[idx] = newName;
    if(state.activeFile===oldName) state.activeFile = newName;
    refreshTabs();
    refreshFileTree();
    showToast(`Archivo renombrado: ${oldName} → ${newName}`);
    updateStatusBar();
    persistProject();
    return true;
  }

  function getCurrentContent(name){
    const model = state.models.get(name);
    if(model) return model.getValue();
    return state.files.get(name)?.content || '';
  }

  // Construye un documento para el iframe con consola conectada
  function buildHtml(entryName){
    const entry = state.files.get(entryName);
    const cssList = Array.from(state.files.values()).filter(f=>f.ext==='.css');
    const jsList = Array.from(state.files.values()).filter(f=>f.ext==='.js');

    const userHtml = getCurrentContent(entryName);

    const consoleBridge = `\n<script>(function(){\n  const _ser = (v)=>{ try{ return typeof v==='object' && v!==null ? (v.stack? v.stack : JSON.stringify(v)) : String(v); }catch(e){ return String(v); } };\n  const _post = (payload)=>{ try{ parent && parent.postMessage(Object.assign({ __mini_console__: true }, payload), '*'); }catch(e){} };\n  const orig = { log: console.log, warn: console.warn, error: console.error };\n  console.log = function(){ _post({ type:'log', args: Array.from(arguments).map(_ser) }); return orig.log.apply(console, arguments); };\n  console.warn = function(){ _post({ type:'warn', args: Array.from(arguments).map(_ser) }); return orig.warn.apply(console, arguments); };\n  console.error = function(){ _post({ type:'error', args: Array.from(arguments).map(_ser) }); return orig.error.apply(console, arguments); };\n  window.addEventListener('error', function(ev){ _post({ type:'error', args:[String(ev.message)], stack: ev.error && ev.error.stack ? ev.error.stack : (ev.filename? (ev.filename+':'+ev.lineno+':'+ev.colno) : '') }); });\n  window.addEventListener('unhandledrejection', function(ev){ var r=ev.reason; _post({ type:'error', args:[String(r&&r.message||r)], stack: r&&r.stack ? r.stack : '' }); });\n  window.open = function(){ throw new Error('Popups bloqueados'); };\n  try { Object.defineProperty(window, 'top', { get(){ throw new Error('Acceso a window.top bloqueado'); }, configurable: false }); } catch(e) {}\n})();<\/script>\n`;

    const resetCss = `/* reset anti-overflow */\nhtml,body{margin:0;overflow-x:hidden;}\nimg,video,canvas,svg{max-width:100%;height:auto;}\npre{white-space:pre-wrap;word-break:break-word;overflow-x:auto;}\n*{box-sizing:border-box;}\n`;
    const inlinedCss = [`<style data-name="__reset.css">\n${resetCss}\n</style>`]
      .concat(cssList.map(f=>`<style data-name="${f.name}">\n${getCurrentContent(f.name)}\n</style>`))
      .join('\n');
    const inlinedJs = jsList.map(f=>`<script data-name="${f.name}">\n${getCurrentContent(f.name)}\n//# sourceURL=${f.name}\n<\/script>`).join('\n');

    // Si el usuario provee un html completo, lo respetamos agregando puente y recursos al final del body
    const hasHtmlTag = /<html[\s>]/i.test(userHtml);
    if(hasHtmlTag){
      return userHtml.replace(/<\/(body|html)>/i, (m)=>`${consoleBridge}${inlinedJs}${m}`).replace(/<head[\s>][\s\S]*?<\/head>/i, (head)=>head.replace(/<\/head>/i, `${inlinedCss}</head>`));
    }

    return `<!doctype html>\n<html>\n<head>\n<meta charset=\"utf-8\"/>\n${inlinedCss}\n</head>\n<body>\n${userHtml}\n${consoleBridge}${inlinedJs}\n</body>\n</html>`;
}

async function runProject(show=true){
  clearConsole();
  const entry = el.entrySelect.value;
  if(!entry){ log('warn','Selecciona un archivo HTML de entrada.'); return; }

  // Confirmación modal propia
  if(show && state.confirmOnRun){
    const ok = await qiConfirm('Ejecutar vista previa', 'Se recargará el iframe con tu código actual');
    if(!ok) return;
  }

// Actualizar contenidos de state.files desde modelos
for(const name of state.files.keys()){
  const model = state.models.get(name);
  if(model){ state.files.get(name).content = model.getValue(); }
}

const html = buildHtml(entry);

// Usar iframe visible en #preview
const iframe = document.getElementById('runner');
if(iframe){
  iframe.setAttribute('sandbox', 'allow-scripts allow-modals');
  iframe.srcdoc = html;
}
// Mostrar preview si la ejecución es manual
if(show) showPreview();
if(show){
  setStatusMessage('Vista previa actualizada');
} else if(state.viewMode === 'split'){
  setStatusMessage('Vista previa sincronizada', { timeout: 2500 });
}
updateStatusBar();
    if(!window.__miniConsoleListenerInstalled){
      window.addEventListener('message', onMessageFromIframe);
      window.__miniConsoleListenerInstalled = true;
    }

    // Animación del botón Run (solo en ejecución manual)
    if(show && gsapAvailable()){
      window.gsap.fromTo(el.btnRun, {scale:1}, {scale:1.05, duration:0.08, yoyo:true, repeat:1, ease:'power1.out'});
    }
    log('log', `Ejecutando ${entry}...`);
    if(show) showToast(`Ejecutando: ${entry}`);
  }

  function onMessageFromIframe(ev){
    const d = ev.data;
    if(!d || !d.__mini_console__) return;
    const type = d.type;
    const text = Array.isArray(d.args)? d.args.join(' ') : String(d.args||'');
    if(type==='error' && d.stack){
      const loc = parseStackForLocation(d.stack);
      if(loc && state.files.has(loc.file)){
        const wrapper = document.createElement('div');
        const msg = document.createElement('span');
        msg.textContent = text + ' ';
        const link = document.createElement('a');
        link.href = 'javascript:void(0)';
        link.className = 'log-link';
        link.textContent = `${loc.file}:${loc.line}:${loc.col}`;
        link.onclick = ()=> gotoLocation(loc.file, loc.line, loc.col);
        wrapper.appendChild(msg);
        wrapper.appendChild(link);
        logNode('error', wrapper);
        return;
      }
    }
    log(type, text);
  }

  // Validaciones de subida/creación
  function validateNewFile(name, size){
    if(!isAllowed(name)){
      log('error', 'Solo se permiten .html, .css, .js');
      return false;
    }
    if(size != null && size > MAX_FILE_SIZE){
      log('error', `Archivo demasiado grande (>500KB): ${name}`);
      return false;
    }
    return true;
  }

  // Eventos barra superior
  el.btnNew.addEventListener('click', async ()=>{
    const name = await qiPrompt('Nuevo archivo', 'index.html / style.css / app.js', '', 'Solo .html, .css o .js');
    if(!name) return;
    if(!validateNewFile(name)) return;
    if(state.files.has(name)) return log('error','Ya existe un archivo con ese nombre.');
    addOrUpdateFile(name, '');
    openFile(name);
  });
  // Guardado manual inmediato
  el.btnSave?.addEventListener('click', async ()=>{
    syncModelsToState();
    await persistProject();
    showToast('Proyecto guardado');
  });
  el.btnUpload.addEventListener('click', ()=> el.fileUpload.click());
  el.fileUpload.addEventListener('change', (e)=>{
    const files = Array.from(e.target.files||[]);
    files.forEach(f=>{
      if(!validateNewFile(f.name, f.size)) return;
      const reader = new FileReader();
      reader.onload = ()=>{
        addOrUpdateFile(f.name, String(reader.result||''));
      };
      reader.readAsText(f);
    });
    el.fileUpload.value = '';
  });
  // ZIP Import/Export
  el.btnImportZip?.addEventListener('click', ()=> el.zipUpload.click());
  el.zipUpload?.addEventListener('change', async (e)=>{
    const f = e.target.files?.[0];
    if(!f) return; if(!window.JSZip){ showToast('JSZip no cargado'); return; }
    try{
      const zip = await JSZip.loadAsync(f);
      const entries = Object.keys(zip.files);
      for(const path of entries){
        if(zip.files[path].dir) continue;
        const name = path.split('/').pop();
        if(!name) continue;
        if(!validateNewFile(name)) continue;
        const content = await zip.files[path].async('string');
        const cleanPath = path.split('/').filter(Boolean);
        const base = cleanPath.pop();
        const folderPath = cleanPath.join('/');
        if(folderPath) state.folders.add(folderPath);
        const full = folderPath ? (folderPath + '/' + base) : base;
        addOrUpdateFile(full, content);
      }
      showToast('ZIP importado');
      refreshFileTree();
    }catch(err){ log('error', 'Error al importar ZIP'); }
    el.zipUpload.value = '';
  });
  el.btnExportZip?.addEventListener('click', async ()=>{
    if(!window.JSZip){ showToast('JSZip no cargado'); return; }
    const zip = new JSZip();
    for(const [name, file] of state.files){
      zip.file(name, getCurrentContent(name));
    }
    const blob = await zip.generateAsync({type:'blob'});
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'project.zip';
    a.click();
    URL.revokeObjectURL(a.href);
    showToast('ZIP exportado');
  });
  el.btnRun.addEventListener('click', ()=> runProject(true));
  el.btnClearConsole.addEventListener('click', clearConsole);
  el.btnAutoRun?.addEventListener('click', ()=>{
    state.autoRun = !state.autoRun;
    el.btnAutoRun.classList.toggle('active', state.autoRun);
    updateStatusAuto();
    setStatusMessage(state.autoRun ? 'Auto-Run activado' : 'Auto-Run desactivado', { timeout: 2200 });
    showToast(state.autoRun? 'Auto-Run activado' : 'Auto-Run desactivado');
    try{ localStorage.setItem('mini_editor_autorun', String(state.autoRun)); }catch(e){}
  });
  // Guardar selección de archivo de entrada
  el.entrySelect?.addEventListener('change', ()=>{
    try{ localStorage.setItem('mini_entry_file', el.entrySelect.value); }catch(e){}
  });

  // Filtros de consola
  function setConsoleFilter(f){
    state.consoleFilter = f;
    el.btnFilterAll?.classList.toggle('active', f==='all');
    el.btnFilterInfo?.classList.toggle('active', f==='info');
    el.btnFilterWarn?.classList.toggle('active', f==='warn');
    el.btnFilterError?.classList.toggle('active', f==='error');
    applyConsoleFilter();
  }
  function applyConsoleFilter(){
    const nodes = el.consoleOutput.querySelectorAll('.log-line');
    nodes.forEach(n=>{
      const t = n.dataset.type;
      n.style.display = (state.consoleFilter==='all' || state.consoleFilter===t) ? '' : 'none';
    });
  }

  // ====== Buscar / Reemplazar ======
  const findState = { matches: [], index: -1, lastQuery: '' };
  function showFindbar(){
    if(!el.findbar) return;
    if(!el.findbar.classList.contains('hidden')) return;
    el.findbar.classList.remove('hidden');
    if(gsapAvailable()){
      window.gsap.fromTo(el.findbar, {opacity:0, y:-4}, {opacity:1, y:0, duration:0.12, ease:'power1.out'});
    }
  }
  function hideFindbar(){
    if(!el.findbar) return;
    if(el.findbar.classList.contains('hidden')) return;
    if(gsapAvailable()){
      window.gsap.to(el.findbar, {opacity:0, y:-3, duration:0.1, ease:'power1.in', onComplete:()=> el.findbar.classList.add('hidden')});
    } else {
      el.findbar.classList.add('hidden');
    }
  }
  function collectMatches(){
    const model = state.editor.getModel();
    const q = el.findInput.value || '';
    if(!model || !q){ findState.matches = []; findState.index = -1; return; }
    if(findState.lastQuery !== q){ findState.index = -1; }
    findState.lastQuery = q;
    findState.matches = model.findMatches(q, true, false, false, null, true);
  }
  function selectMatch(i){
    const model = state.editor.getModel();
    if(!model || !findState.matches.length) return;
    const m = findState.matches[i];
    state.editor.setSelection(m.range);
    state.editor.revealRangeInCenter(m.range);
  }
  function findNext(){
    collectMatches();
    if(!findState.matches.length) return;
    findState.index = (findState.index + 1) % findState.matches.length;
    selectMatch(findState.index);
  }
  function findPrev(){
    collectMatches();
    if(!findState.matches.length) return;
    findState.index = (findState.index - 1 + findState.matches.length) % findState.matches.length;
    selectMatch(findState.index);
  }
  function replaceOne(){
    const model = state.editor.getModel();
    if(!model) return;
    collectMatches();
    if(findState.index < 0){ findNext(); return; }
    const m = findState.matches[findState.index];
    const text = el.replaceInput.value || '';
    model.pushEditOperations([], [{ range: m.range, text }], ()=>null);
    persistProject();
    findNext();
  }
  function replaceAll(){
    const model = state.editor.getModel();
    if(!model) return;
    collectMatches();
    const text = el.replaceInput.value || '';
    const edits = findState.matches.map(m=> ({ range: m.range, text }));
    model.pushEditOperations([], edits, ()=>null);
    persistProject();
    showToast('Reemplazado todo');
  }

  // Eventos barra de búsqueda
  el.btnFindNext?.addEventListener('click', findNext);
  el.btnFindPrev?.addEventListener('click', findPrev);
  el.btnReplace?.addEventListener('click', replaceOne);
  el.btnReplaceAll?.addEventListener('click', replaceAll);
  el.btnFindClose?.addEventListener('click', hideFindbar);
  el.findInput?.addEventListener('keydown', (e)=>{ if(e.key==='Enter'){ e.preventDefault(); findNext(); }});
  el.replaceInput?.addEventListener('keydown', (e)=>{ if(e.key==='Enter'){ e.preventDefault(); replaceOne(); }});
  document.addEventListener('keydown', (e)=>{
    if(e.ctrlKey && !e.shiftKey && e.key.toLowerCase()==='f'){ e.preventDefault(); showFindbar(); el.findInput?.focus(); el.findInput?.select(); }
    if(e.ctrlKey && !e.shiftKey && e.key.toLowerCase()==='h'){ e.preventDefault(); showFindbar(); el.replaceInput?.focus(); el.replaceInput?.select(); }
    if(e.key === 'Escape'){ hideFindbar(); }
  });
  el.btnFilterAll?.addEventListener('click', ()=> setConsoleFilter('all'));
  el.btnFilterInfo?.addEventListener('click', ()=> setConsoleFilter('info'));
  el.btnFilterWarn?.addEventListener('click', ()=> setConsoleFilter('warn'));
  el.btnFilterError?.addEventListener('click', ()=> setConsoleFilter('error'));
  // Console zoom controls
  el.btnConsoleZoomIn?.addEventListener('click', ()=>{ state.consoleFontSize+=1; applyConsoleZoom(); });
  el.btnConsoleZoomOut?.addEventListener('click', ()=>{ state.consoleFontSize-=1; applyConsoleZoom(); });
  el.btnConsoleZoomReset?.addEventListener('click', ()=>{ state.consoleFontSize=13; applyConsoleZoom(); });
  // Ctrl + wheel over console to zoom
  el.console?.addEventListener('wheel', (e)=>{
    if(!e.ctrlKey) return;
    e.preventDefault();
    state.consoleFontSize += (e.deltaY < 0 ? 1 : -1);
    applyConsoleZoom();
  }, { passive:false });

  // Persistencia: guardar en cambios
  async function persistProject(){
    // Garantiza sincronizar modelos → state antes de guardar
    syncModelsToState();
    const obj = {};
    for(const [name] of state.files){ obj[name] = getCurrentContent(name); }
    // Guardar en IndexedDB si está disponible
    // 1) IndexedDB nativo (robusto en todos los orígenes http)
    try{ await idbReady; await idbSet('files', obj); }catch(e){}
    try{ await idbReady; await idbSet('folders', Array.from(state.folders)); }catch(e){}
    // 2) localforage (si está disponible)
    try{ if(window.localforage) await localforage.setItem('mini_project_files', obj); }catch(e){}
    try{ if(window.localforage) await localforage.setItem('mini_project_folders', Array.from(state.folders)); }catch(e){}
    // Respaldo en localStorage (siempre)
    try{
      localStorage.setItem('mini_project_files_backup', JSON.stringify(obj));
      localStorage.setItem('mini_project_folders_backup', JSON.stringify(Array.from(state.folders)));
    }catch(e){}
  }

  // Restaurar desde respaldo localStorage
  async function restoreFromBackup(){
    // Intenta restablecer desde localStorage backup
    try{
      const filesBackup = localStorage.getItem('mini_project_files_backup');
      const foldersBackup = localStorage.getItem('mini_project_folders_backup');
      if(filesBackup){
        const files = JSON.parse(filesBackup || '{}');
        const folders = JSON.parse(foldersBackup || '[]');
        if(Object.keys(files).length){
          state.files.clear();
          Object.entries(files).forEach(([name, content])=> addOrUpdateFile(name, content));
          folders.forEach(f=> state.folders.add(f));
          return true;
        }
      }
    }catch(e){}
    return false;
  }

  // ===== Sidebar menú (tres puntos) =====
  if(el.sidebarMoreTrigger && el.sidebarMore){
    const btn = el.sidebarMoreTrigger.querySelector('button');
    btn?.addEventListener('click', ()=>{
      const isHidden = el.sidebarMore.classList.contains('hidden');
      if(isHidden){
        el.sidebarMore.classList.remove('hidden');
        if(gsapAvailable()) window.gsap.fromTo(el.sidebarMore, {opacity:0, y:-4, scale:0.98}, {opacity:1, y:0, scale:1, duration:0.14});
      } else {
        if(gsapAvailable()) window.gsap.to(el.sidebarMore, {opacity:0, y:-3, scale:0.98, duration:0.12, onComplete:()=> el.sidebarMore.classList.add('hidden')});
        else el.sidebarMore.classList.add('hidden');
      }
    });
    document.addEventListener('click', (e)=>{
      if(!el.sidebarMore || el.sidebarMore.classList.contains('hidden')) return;
      if(!el.sidebarMore.contains(e.target) && !el.sidebarMoreTrigger.contains(e.target)){
        el.sidebarMore.classList.add('hidden');
      }
    });
    // Delegación para el menú de tres puntos
    el.sidebarMore.addEventListener('click', async (ev)=>{
      const b = ev.target.closest('button[data-action]');
      if(!b) return;
      const action = b.getAttribute('data-action');
      if(action === 'new-file'){
        const name = await qiPrompt('Nuevo archivo', 'carpeta/archivo.js', '', 'Solo .html, .css o .js');
        if(!name) return;
        if(!validateNewFile(name)) return;
        const folderPath = parentPath(name);
        if(folderPath) state.folders.add(folderPath);
        addOrUpdateFile(name, '');
        refreshFileTree();
        animateTreeAppear(name);
      } else if(action === 'new-folder'){
        const p = await qiPrompt('Nueva carpeta', 'src/components', '', 'Se creará la ruta si no existe');
        if(!p) return;
        const fp = p.replace(/^\/+|\/+$/g,'');
        state.folders.add(fp);
        persistProject();
        refreshFileTree();
        animateTreeAppear(fp);
      } else if(action === 'import-zip'){
        el.zipUpload?.click();
      }
      el.sidebarMore.classList.add('hidden');
    });
  }

  // Menú contextual del árbol (renombrar / eliminar)
  let contextTargetName = null;
  function showContextMenu(x, y, name){
    contextTargetName = name;
    const menu = document.getElementById('contextMenu');
    if(!menu) return;
    menu.style.left = x + 'px';
    menu.style.top = y + 'px';
    menu.classList.remove('hidden');
  }
  function hideContextMenu(){
    const menu = document.getElementById('contextMenu');
    if(menu) menu.classList.add('hidden');
  }
  document.addEventListener('click', (e)=>{
    const menu = document.getElementById('contextMenu');
    if(!menu) return;
    if(!menu.classList.contains('hidden') && !menu.contains(e.target)){
      hideContextMenu();
    }
  });
  document.addEventListener('keydown', (e)=>{ if(e.key==='Escape') hideContextMenu(); });
  // Acciones del menú contextual
  (function wireContextMenu(){
    const menu = document.getElementById('contextMenu');
    if(!menu) return;
    menu.addEventListener('click', async (e)=>{
      const btn = e.target.closest('button[data-action]');
      if(!btn) return;
      const action = btn.getAttribute('data-action');
      const name = contextTargetName;
      if(!name) return;
      if(action === 'rename'){
        const base = await qiPrompt('Renombrar', 'nuevo-nombre o ruta completa', name, 'Puedes incluir carpeta/ruta');
        if(!base) return; if(!isAllowed(base)) { log('error','Nombre inválido'); return; }
        const oldFolder = parentPath(name);
        const newFolder = parentPath(base);
        if(newFolder) state.folders.add(newFolder);
        renameFile(name, base);
        if(oldFolder && !hasAnyUnder(oldFolder)) state.folders.delete(oldFolder);
        persistProject(); refreshFileTree();
      } else if(action === 'delete'){
        if(isFolderPath(name)){
          if(!confirm('Eliminar carpeta y todo su contenido?')) return;
          deleteFolder(name);
        } else {
          if(!confirm('Eliminar archivo?')) return;
          removeFile(name);
        }
        persistProject(); refreshFileTree();
      }
      hideContextMenu();
    });
  })();

  function isFolderPath(p){ return state.folders.has(p); }
  function hasAnyUnder(folder){
    const prefix = folder.endsWith('/')? folder : folder + '/';
    for(const k of state.files.keys()){ if(k.startsWith(prefix)) return true; }
    for(const f of state.folders){ if(f!==folder && (f===folder || f.startsWith(prefix))) return true; }
    return false;
  }
  function deleteFolder(folder){
    const prefix = folder.endsWith('/')? folder : folder + '/';
    // eliminar archivos
    for(const name of Array.from(state.files.keys())){
      if(name.startsWith(prefix)) removeFile(name);
    }
    // eliminar subcarpetas
    for(const f of Array.from(state.folders)){ if(f===folder || f.startsWith(prefix)) state.folders.delete(f); }
  }

  // Inicializar Monaco y proyecto demo
  function initMonaco(){
    require(['vs/editor/editor.main'], function(){
      state.editor = monaco.editor.create(el.editor, {
        theme: 'vs-dark',
        automaticLayout: true,
        fontSize: 14,
        minimap: { enabled: false },
        wordWrap: 'on',
        wrappingIndent: 'deepIndent',
        tabSize: 2,
        insertSpaces: true,
        detectIndentation: false,
        autoIndent: 'advanced',
        formatOnType: true,
        formatOnPaste: true,
        quickSuggestions: true,
        suggestOnTriggerCharacters: true,
        autoClosingBrackets: 'always',
        autoClosingQuotes: 'always',
        wordBasedSuggestions: true,
        snippetSuggestions: 'inline',
        cursorBlinking: 'phase',
        cursorSmoothCaretAnimation: true,
        cursorStyle: 'line',
        renderLineHighlight: 'all',
        renderLineHighlightOnlyWhenFocus: false,
        mouseWheelZoom: true,
      });

      // Snippets de HTML: '!' → HTML5 boilerplate, 'link:css', 'script:src'
      monaco.languages.registerCompletionItemProvider('html', {
        triggerCharacters: ['!', ':', 's', 'l'],
        provideCompletionItems: (model, position) => {
          const suggestions = [];
          const lineText = model.getLineContent(position.lineNumber);
          const before = lineText.slice(0, position.column - 1);
          const trimmed = before.trim();

          // '!': al inicio de archivo o línea
          if(trimmed === '!'){
            const boiler = [
              '<!doctype html>',
              '<html lang="es">',
              '<head>',
              '  <meta charset="utf-8"/>',
              '  <meta name="viewport" content="width=device-width, initial-scale=1"/>',
              '  <title>${1:Proyecto}</title>',
              '  <link rel="stylesheet" href="${2:styles.css}">',
              '</head>',
              '<body>',
              '  ${3:<!-- contenido -->}',
              '  <script src="${4:script.js}"></script>',
              '</body>',
              '</html>'
            ].join('\n');
            suggestions.push({
              label: '! → HTML5 boilerplate',
              kind: monaco.languages.CompletionItemKind.Snippet,
              insertText: boiler,
              insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
              range: new monaco.Range(position.lineNumber, 1, position.lineNumber, lineText.length+1)
            });
          }

          // link:css → link stylesheet
          if(/(^|\s)link:css$/.test(trimmed)){
            suggestions.push({
              label: 'link:css',
              kind: monaco.languages.CompletionItemKind.Snippet,
              insertText: '<link rel="stylesheet" href="${1:styles.css}">',
              insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
              range: null
            });
          }
          // script:src → script con src
          if(/(^|\s)script:src$/.test(trimmed)){
            suggestions.push({
              label: 'script:src',
              kind: monaco.languages.CompletionItemKind.Snippet,
              insertText: '<script src="${1:script.js}"><\/script>',
              insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
              range: null
            });
          }
          return { suggestions };
        }
      });

      // Autocompletado de atributos y valores HTML (contextual básico)
      const HTML_ATTRS = {
        global: ['id','class','style','title','lang','dir','hidden','tabindex'],
        a: ['href','target','rel','download'],
        img: ['src','alt','width','height','loading'],
        link: ['rel','href','as','type','crossorigin'],
        meta: ['charset','name','content','http-equiv'],
        script: ['src','type','defer','async'],
        input: ['type','name','value','placeholder','checked','disabled'],
        button: ['type','disabled'],
        form: ['action','method','enctype','target'],
      };
      const VALUE_SUGGEST = {
        target: ['_blank','_self','_parent','_top'],
        rel: ['stylesheet','noopener','noreferrer','preload','prefetch'],
        as: ['script','style','image','font'],
        type: ['text','password','email','number','checkbox','radio','button','module','text/javascript','text/css'],
        loading: ['lazy','eager'],
        method: ['get','post'],
        'http-equiv': ['refresh','content-type']
      };

      // Utilidades para sugerir clases e ids del proyecto
      function collectCssClasses(){
        const classes = new Set();
        for(const [name, file] of state.files){
          if(file.ext !== '.css') continue;
          const text = getCurrentContent(name);
          // Busca .clase, omite puntos en propiedades
          const re = /\.([a-zA-Z0-9_-]+)/g; let m;
          while((m = re.exec(text))){ classes.add(m[1]); }
        }
        return Array.from(classes).sort();
      }
      function collectHtmlIds(){
        const ids = new Set();
        for(const [name, file] of state.files){
          if(file.ext !== '.html') continue;
          const text = getCurrentContent(name);
          const re = /\bid\s*=\s*["']([^"']+)["']/gi; let m;
          while((m = re.exec(text))){ ids.add(m[1]); }
        }
        return Array.from(ids).sort();
      }
      function currentTag(model, position){
        const text = model.getValueInRange(new monaco.Range(Math.max(1, position.lineNumber-10), 1, position.lineNumber, position.column));
        const m = text.match(/<([a-zA-Z0-9-]+)([^>]*)$/);
        return m ? m[1].toLowerCase() : null;
      }
      function insideTag(model, position){
        const text = model.getValueInRange(new monaco.Range(position.lineNumber, 1, position.lineNumber, position.column));
        const open = (text.lastIndexOf('<') > text.lastIndexOf('>'));
        return open;
      }
      monaco.languages.registerCompletionItemProvider('html', {
        triggerCharacters: [' ', '"', '\'', '='],
        provideCompletionItems: (model, position) => {
          if(!insideTag(model, position)) return { suggestions: [] };
          const tag = currentTag(model, position);
          const attrs = new Set([...(HTML_ATTRS.global||[]), ...((HTML_ATTRS[tag]||[]))]);
          // Si estamos justo después de un atributo y un =, ofrecer valores
          const line = model.getLineContent(position.lineNumber).slice(0, position.column-1);
          const attrMatch = line.match(/([a-zA-Z0-9:-]+)\s*=\s*["']?[^"']*$/);
          if(attrMatch){
            const attrName = attrMatch[1];
            // Sugerir rutas de archivos para src/href
            if(attrName==='src' || attrName==='href'){
              const items = Array.from(state.files.keys());
              const suggestions = items.map(n=>({
                label: n,
                kind: monaco.languages.CompletionItemKind.File,
                insertText: n,
                range: null,
              }));
              return { suggestions };
            }
            // Sugerir ids cuando el valor inicia con #
            const prev = line;
            if((attrName==='href' || attrName==='aria-labelledby' || attrName==='for') && /#?$/.test(prev)){
              const ids = collectHtmlIds();
              const suggestions = ids.map(id=>({
                label: '#' + id,
                kind: monaco.languages.CompletionItemKind.Reference,
                insertText: '#' + id,
                range: null,
              }));
              return { suggestions };
            }
            // Sugerir clases CSS para atributo class
            if(attrName==='class'){
              const classes = collectCssClasses();
              const suggestions = classes.map(c=>({
                label: c,
                kind: monaco.languages.CompletionItemKind.Keyword,
                insertText: c + ' ',
                range: null,
              }));
              return { suggestions };
            }
            const vals = VALUE_SUGGEST[attrName] || [];
            const suggestions = vals.map(v=>({
              label: v,
              kind: monaco.languages.CompletionItemKind.Value,
              insertText: v,
              range: null,
            }));
            return { suggestions };
          }
          const suggestions = Array.from(attrs).map(a=>({
            label: a,
            kind: monaco.languages.CompletionItemKind.Property,
            insertText: `${a}="$1"` ,
            insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
            range: null,
          }));
          return { suggestions };
        }
      });

      // Ctrl+Click: abrir archivo local referenciado en href/src
      function fileRefUnderCursor(model, position){
        const line = model.getLineContent(position.lineNumber);
        // Buscar atributo src/href cuyo valor incluya la columna actual
        // Ej: <script src="script.js">
        const re = /(src|href)\s*=\s*(["'])([^"']+)\2/g; let m;
        while((m = re.exec(line))){
          const startCol = m.index + m[1].length + (line.slice(m.index).match(/^\s*=\s*["']/)?.[0].length || 0) + 1; // posición después de la comilla de apertura
          const value = m[3];
          const openQuoteIndex = line.indexOf(m[2], m.index);
          const valueStart = openQuoteIndex + 1;
          const valueEnd = valueStart + value.length; // exclusive
          if(position.column-1 >= valueStart && position.column-1 <= valueEnd){
            return value;
          }
        }
        return null;
      }
      function normalizePath(parts){
        const stack = [];
        for(const p of parts){
          if(!p || p === '.') continue;
          if(p === '..') stack.pop(); else stack.push(p);
        }
        return stack.join('/');
      }
      function resolveRefPath(ref, fromFile){
        if(/^https?:\/\//i.test(ref)) return null; // externo
        if(ref.startsWith('/')){
          return ref.replace(/^\/+/, '');
        }
        const baseDir = parentPath(fromFile) || '';
        const parts = (baseDir? baseDir.split('/') : []).concat(ref.split('/'));
        return normalizePath(parts);
      }
      state.editor.onMouseDown((e)=>{
        if(!e.event.ctrlKey) return;
        const pos = e.target.position; if(!pos) return;
        const model = state.editor.getModel(); if(!model) return;
        if(model.getLanguageId() !== 'html') return;
        const ref = fileRefUnderCursor(model, pos);
        if(!ref) return;
        const resolved = resolveRefPath(ref, state.activeFile || '');
        if(resolved && state.files.has(resolved)){
          openFile(resolved);
          showToast(`Abierto: ${resolved}`);
          e.event.preventDefault();
        } else if(state.files.has(ref)){
          openFile(ref);
          showToast(`Abierto: ${ref}`);
          e.event.preventDefault();
        } else {
          showToast(`No se encontró: ${ref}`);
        }
      });

      // Definir temas personalizados
      defineThemes();

      // Preparar menú de temas
      setupThemeMenu();
      // Preparar menú de acento de UI
      setupAccentMenu();

      // Aplicar último tema usado si existe
      const saved = localStorage.getItem('mini_editor_theme');
      if(saved){ applyTheme(saved, {markActive:true}); }

      // Aplicar acento de UI si existe
      const savedAccent = localStorage.getItem('mini_ui_accent');
      if(savedAccent){ applyAccent(savedAccent); }

      // Restaurar estado de Auto-Run
      const savedAuto = localStorage.getItem('mini_editor_autorun');
      if(savedAuto === 'true'){
        state.autoRun = true;
        el.btnAutoRun?.classList.add('active');
      } else if(savedAuto === null){
        // Por defecto: Auto-Run activado la primera vez
        state.autoRun = true;
        el.btnAutoRun?.classList.add('active');
        try{ localStorage.setItem('mini_editor_autorun', 'true'); }catch(e){}
      }
      updateStatusAuto();

      // Emmet avanzado para HTML/CSS (y JSX si fuera el caso)
      try {
        if (window.emmetMonaco) {
          window.emmetMonaco.emmetHTML(monaco, state.editor);
          window.emmetMonaco.emmetCSS(monaco, state.editor);
        }
      } catch(e) { /* no-op */ }

      // Autocompletado HTML: snippets de etiquetas comunes
      const htmlTagSnippets = [
        { label: 'div', insertText: '<div>$0</div>' },
        { label: 'span', insertText: '<span>$0</span>' },
        { label: 'img', insertText: '<img src="$1" alt="$2" />' },
        { label: 'a', insertText: '<a href="$1">$0</a>' },
        { label: 'h1', insertText: '<h1>$0</h1>' },
        { label: 'h2', insertText: '<h2>$0</h2>' },
        { label: 'h3', insertText: '<h3>$0</h3>' },
        { label: 'p', insertText: '<p>$0</p>' },
        { label: 'ul', insertText: '<ul>\n  <li>$0</li>\n</ul>' },
        { label: 'link', insertText: '<link rel="stylesheet" href="$1" />' },
        { label: 'script', insertText: '<script src="$1"><\/script>' },
        { label: 'meta', insertText: '<meta charset="utf-8" />' },
        { label: 'header', insertText: '<header>$0</header>' },
        { label: 'footer', insertText: '<footer>$0</footer>' },
        { label: 'section', insertText: '<section>$0</section>' },
        { label: 'article', insertText: '<article>$0</article>' },
        { label: 'nav', insertText: '<nav>$0</nav>' },
        { label: 'button', insertText: '<button type="button">$0</button>' },
        { label: 'input', insertText: '<input type="$1" placeholder="$2" />' },
      ];

      monaco.languages.registerCompletionItemProvider('html', {
        triggerCharacters: ['<', ' ', '/', '"'],
        provideCompletionItems: (model, position) => {
          const word = model.getWordUntilPosition(position);
          const range = new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn);
          const suggestions = htmlTagSnippets.map(s => ({
            label: s.label,
            kind: monaco.languages.CompletionItemKind.Snippet,
            insertText: s.insertText,
            insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
            range,
          }));
          return { suggestions };
        }
      });

      // Forzar apertura de sugerencias al tipear en HTML (letras o '<')
      state.editor.onKeyUp((e)=>{
        const model = state.editor.getModel();
        if(!model) return;
        if(model.getLanguageId() !== 'html') return;
        const code = e.keyCode;
        const isLetter = (code >= monaco.KeyCode.KeyA && code <= monaco.KeyCode.KeyZ);
        if (isLetter || code === monaco.KeyCode.LessThan) {
          state.editor.trigger('keyboard', 'editor.action.triggerSuggest', {});
        }
      });

      // Formateo automático con Prettier al presionar Enter
      function formatActiveModel(){
        const model = state.editor.getModel();
        if(!model || !window.prettier || !window.prettierPlugins) return;
        const lang = model.getLanguageId();
        const parser = prettierParserForLanguage(lang);
        if(!parser) return;
        const code = model.getValue();
        try {
          const formatted = window.prettier.format(code, { parser, plugins: window.prettierPlugins, tabWidth: 2, useTabs: false, singleQuote: false });
          if(formatted && formatted !== code){
            const pos = state.editor.getPosition();
            model.pushEditOperations([], [{ range: model.getFullModelRange(), text: formatted }], () => null);
            if(pos) state.editor.setPosition(pos);
          }
        } catch(err){
          console.warn('Prettier error:', err);
        }
      }
      state.editor.onKeyUp((e)=>{
        // Enter keyCode 3 (Monaco KeyCode.Enter)
        if(e.keyCode === monaco.KeyCode.Enter){
          // Ejecutar tras el salto de línea
          setTimeout(formatActiveModel, 0);
        }
      });

      // Persistir posición del cursor con debounce
      let cursorDeb=null;
      state.editor.onDidChangeCursorPosition(()=>{
        updateStatusCursor();
        clearTimeout(cursorDeb);
        cursorDeb=setTimeout(()=>{
          const pos = state.editor.getPosition();
          if(!pos) return;
          const af = state.activeFile;
          if(!af) return;
          try{
            localStorage.setItem('mini_cursor_line', String(pos.lineNumber));
            localStorage.setItem('mini_cursor_col', String(pos.column));
          }catch(e){}
        },150);
      });

      // Auto-Run (Live Preview) con debounce 500ms y persistencia SIEMPRE
      let persistDebounce = null;
      state.editor.onDidChangeModelContent(()=>{
        // Ejecutar preview solo si Auto-Run está activo
        if(state.autoRun){
          clearTimeout(state.runDebounce);
          state.runDebounce = setTimeout(()=>{ runProject(false); }, 500);
        }
        updateStatusSize();
        // Persistir SIEMPRE tras cambios con debounce
        clearTimeout(persistDebounce);
        persistDebounce = setTimeout(()=> persistProject(), 600);
      });

      // Persistencia de seguridad periódica (cada 8s)
      setInterval(()=>{ persistProject(); }, 8000);

      // Persistencia: cargar proyecto si existe
      (async ()=>{
        let restored = false;
        // 0) Abrir IndexedDB
        await idbOpen();
        // 1) Intentar desde IndexedDB nativo primero
        try{
          const idbFiles = await idbGet('files');
          const idbFolders = await idbGet('folders');
          if(idbFiles && typeof idbFiles==='object' && Object.keys(idbFiles).length){
            state.files.clear();
            Object.entries(idbFiles).forEach(([n,c])=> addOrUpdateFile(n,c));
            if(Array.isArray(idbFolders)) idbFolders.forEach(p=> state.folders.add(p));
            const last = localStorage.getItem('mini_active_file');
            if(last && state.files.has(last)) openFile(last); else if(state.files.has('index.html')) openFile('index.html');
            refreshTabs(); refreshFileTree(); showToast('Proyecto restaurado');
            const ln = parseInt(localStorage.getItem('mini_cursor_line')||'0');
            const col = parseInt(localStorage.getItem('mini_cursor_col')||'0');
            if(ln>0 && col>0){ try{ state.editor.setPosition({lineNumber:ln, column:col}); state.editor.revealLineInCenter(ln); }catch(e){} }
            restored = true;
          }
        }catch(e){}
        try{
          if(window.localforage){
            const saved = await localforage.getItem('mini_project_files');
            if(saved && typeof saved==='object' && Object.keys(saved).length){
              state.files.clear();
              Object.entries(saved).forEach(([n,c])=> addOrUpdateFile(n,c));
              const last = localStorage.getItem('mini_active_file');
              if(last && state.files.has(last)) openFile(last); else if(state.files.has('index.html')) openFile('index.html');
              refreshTabs(); refreshFileTree(); showToast('Proyecto restaurado');
              const ln = parseInt(localStorage.getItem('mini_cursor_line')||'0');
              const col = parseInt(localStorage.getItem('mini_cursor_col')||'0');
              if(ln>0 && col>0){ try{ state.editor.setPosition({lineNumber:ln, column:col}); state.editor.revealLineInCenter(ln); }catch(e){} }
              restored = true;
              // Migrar a IndexedDB nativo
              try{ await idbSet('files', saved); }catch(e){}
            }
            const savedFolders = await localforage.getItem('mini_project_folders');
            if(Array.isArray(savedFolders)){
              savedFolders.forEach(p=> state.folders.add(p));
              try{ await idbSet('folders', savedFolders); }catch(e){}
            }
          }
        }catch(e){}
        // Si no restauró desde IndexedDB, intenta desde backup localStorage
        if(!restored){
          const ok = await restoreFromBackup();
          if(ok){
            const last = localStorage.getItem('mini_active_file');
            if(last && state.files.has(last)) openFile(last); else if(state.files.has('index.html')) openFile('index.html');
            refreshTabs(); refreshFileTree(); showToast('Proyecto restaurado (backup)');
            // Migrar a IndexedDB nativo
            try{
              const obj = {}; for(const [name] of state.files){ obj[name] = getCurrentContent(name); }
              await idbSet('files', obj);
              await idbSet('folders', Array.from(state.folders));
            }catch(e){}
            restored = true;
          }
        }
        // Si sigue vacío, crear demo una sola vez
        if(!restored && state.files.size===0){
          addOrUpdateFile('index.html', `<!doctype html>\n<html lang=\"es\">\n<head>\n  <meta charset=\"utf-8\"/>\n  <title>Proyecto Demo</title>\n  <link rel=\"stylesheet\" href=\"styles.css\">\n</head>\n<body>\n  <h1>Hola Mini Editor</h1>\n  <p>Abre la consola y presiona Run.</p>\n  <script src=\"script.js\"></script>\n</body>\n</html>`);
          addOrUpdateFile('styles.css', `body {\n  font-family: system-ui, sans-serif;\n  color: #e6e6e6; background: #121212;\n}\nh1 { color: #4ea1ff; }`);
          addOrUpdateFile('script.js', `console.log('Hola desde script.js');`);
          openFile('index.html');
          refreshTabs(); refreshFileTree();
        }
      })();
    });
  }

  function defineThemes(){
    // Matrix: verde fosforescente sobre negro
    monaco.editor.defineTheme('matrix', {
      base: 'vs-dark', inherit: true,
      semanticHighlighting: true,
      rules: [
        { token: '', foreground: 'd8d8d8' },
        { token: 'comment', foreground: '3f6f3f', fontStyle: 'italic' },
        { token: 'string', foreground: 'ffe38a' },
        { token: 'number', foreground: '66ffcc' },
        { token: 'keyword', foreground: '8cff5a' },
        { token: 'type', foreground: '8afafa' },
        { token: 'function', foreground: 'd8d8d8' },
        { token: 'method', foreground: 'd8d8d8' },
        { token: 'class.name', foreground: '7de3ff', fontStyle: 'bold' },
        { token: 'variable', foreground: 'd8d8d8' },
        { token: 'variable.predefined', foreground: 'aefad1' },
        { token: 'operator', foreground: '5cff7a' },
        { token: 'constant', foreground: 'ffffff' },
        { token: 'enum', foreground: '8afafa' },
        { token: 'enumMember', foreground: 'd8d8d8' },
        { token: 'parameter', foreground: 'b8ffcb' },
        { token: 'property', foreground: '7de3ff' },
        { token: 'namespace', foreground: '8afafa' },
        { token: 'typeParameter', foreground: '8afafa' },
        { token: 'module', foreground: '8afafa' },
        { token: 'regexp', foreground: '7de3b3' },
        { token: 'string.escape', foreground: 'd8ffb0' },
        { token: 'annotation', foreground: '8cff5a' },
        { token: 'invalid', foreground: 'ffffff', background: '6b0000' },
        // HTML/CSS
        { token: 'tag', foreground: '33ff66' },
        { token: 'metatag', foreground: '33ff66' },
        { token: 'attribute.name', foreground: '8cff5a' },
        { token: 'attribute.value', foreground: 'ffe38a' },
        { token: 'delimiter', foreground: '7cf5aa' },
      ],
      colors: {
        'editor.background': '#050505',
        'editorLineNumber.foreground': '#2a6b2a',
        'editorCursor.foreground': '#76ff7a',
        'editor.selectionBackground': '#0f2b14',
        'editor.inactiveSelectionBackground': '#0a1f0d',
        'editor.lineHighlightBackground': '#0f2b1422',
        'editor.lineHighlightBorder': '#0f2b1455',
      }
    });

    // Monokai
    monaco.editor.defineTheme('monokai', {
      base: 'vs-dark', inherit: true,
      semanticHighlighting: true,
      rules: [
        { token: '', foreground: 'f8f8f2' },
        { token: 'comment', foreground: '75715e', fontStyle: 'italic' },
        { token: 'string', foreground: 'e6db74' },
        { token: 'number', foreground: 'ae81ff' },
        { token: 'keyword', foreground: 'f92672' },
        { token: 'type', foreground: '66d9ef' },
        { token: 'function', foreground: 'a6e22e' },
        { token: 'method', foreground: 'a6e22e' },
        { token: 'variable', foreground: 'f8f8f2' },
        { token: 'variable.predefined', foreground: '66d9ef' },
        { token: 'operator', foreground: 'f8f8f2' },
        { token: 'constant', foreground: 'ae81ff' },
        { token: 'enum', foreground: '66d9ef' },
        { token: 'enumMember', foreground: 'f8f8f2' },
        { token: 'parameter', foreground: 'f8f8f2' },
        { token: 'property', foreground: 'a6e22e' },
        { token: 'namespace', foreground: '66d9ef' },
        { token: 'typeParameter', foreground: '66d9ef' },
        { token: 'module', foreground: '66d9ef' },
        { token: 'delimiter', foreground: 'f8f8f2' },
        // HTML/CSS
        { token: 'tag', foreground: '66d9ef' },
        { token: 'attribute.name', foreground: 'a6e22e' },
        { token: 'attribute.value', foreground: 'e6db74' },
        { token: 'regexp', foreground: 'fd971f' },
        { token: 'string.escape', foreground: 'ffd866' },
        { token: 'class.name', foreground: '66d9ef', fontStyle: 'bold' },
      ],
      colors: {
        'editor.background': '#1e1f1c',
        'editorLineNumber.foreground': '#6e6e6e',
        'editorCursor.foreground': '#4ea1ff',
        'editor.selectionBackground': '#49483e',
        'editor.lineHighlightBackground': '#2a2b2444',
        'editor.lineHighlightBorder': '#2a2b2477',
      }
    });

    // Tokyo Night (oscuro)
    monaco.editor.defineTheme('tokyo', {
      base: 'vs-dark', inherit: true,
      semanticHighlighting: true,
      rules: [
        { token: '', foreground: 'c0caf5' },
        { token: 'comment', foreground: '565f89', fontStyle: 'italic' },
        { token: 'string', foreground: '9ece6a' },
        { token: 'number', foreground: 'ff9e64' },
        { token: 'keyword', foreground: 'bb9af7' },
        { token: 'type', foreground: '7dcfff' },
        { token: 'function', foreground: '7dcfff' },
        { token: 'method', foreground: '7dcfff' },
        { token: 'variable', foreground: 'c0caf5' },
        { token: 'variable.predefined', foreground: '7dcfff' },
        { token: 'operator', foreground: 'c0caf5' },
        { token: 'constant', foreground: 'ff9e64' },
        { token: 'enum', foreground: '7aa2f7' },
        { token: 'enumMember', foreground: 'c0caf5' },
        { token: 'parameter', foreground: 'c0caf5' },
        { token: 'property', foreground: '7dcfff' },
        { token: 'namespace', foreground: '7dcfff' },
        { token: 'typeParameter', foreground: '7dcfff' },
        { token: 'module', foreground: '7dcfff' },
        { token: 'delimiter', foreground: 'c0caf5' },
        // HTML/CSS
        { token: 'tag', foreground: '7dcfff' },
        { token: 'attribute.name', foreground: '9ece6a' },
        { token: 'attribute.value', foreground: 'e0af68' },
        { token: 'regexp', foreground: 'f7768e' },
        { token: 'string.escape', foreground: 'c3e88d' },
        { token: 'class.name', foreground: '7aa2f7', fontStyle: 'bold' },
      ],
      colors: {
        'editor.background': '#1a1b26',
        'editorLineNumber.foreground': '#3b4261',
        'editorCursor.foreground': '#7aa2f7',
        'editor.selectionBackground': '#283457',
        'editor.lineHighlightBackground': '#24314a66',
        'editor.lineHighlightBorder': '#24314aaa',
      }
    });

    // Dracula
    monaco.editor.defineTheme('dracula', {
      base: 'vs-dark', inherit: true,
      semanticHighlighting: true,
      rules: [
        { token: '', foreground: 'f8f8f2' },
        { token: 'comment', foreground: '6272a4', fontStyle: 'italic' },
        { token: 'string', foreground: 'f1fa8c' },
        { token: 'number', foreground: 'bd93f9' },
        { token: 'keyword', foreground: 'ff79c6' },
        { token: 'type', foreground: '8be9fd' },
        { token: 'function', foreground: '8be9fd' },
        { token: 'method', foreground: '8be9fd' },
        { token: 'variable', foreground: 'f8f8f2' },
        { token: 'variable.predefined', foreground: '50fa7b' },
        { token: 'operator', foreground: 'f8f8f2' },
        { token: 'delimiter', foreground: 'f8f8f2' },
        // HTML/CSS
        { token: 'tag', foreground: '8be9fd' },
        { token: 'attribute.name', foreground: '50fa7b' },
        { token: 'attribute.value', foreground: 'f1fa8c' },
        { token: 'regexp', foreground: 'ffb86c' },
        { token: 'string.escape', foreground: 'ffb86c' },
        { token: 'class.name', foreground: 'bd93f9', fontStyle: 'bold' },
      ],
      colors: {
        'editor.background': '#282a36',
        'editorLineNumber.foreground': '#5c6276',
        'editorCursor.foreground': '#ff79c6',
        'editor.selectionBackground': '#44475a',
        'editor.lineHighlightBackground': '#3a3d4e66',
        'editor.lineHighlightBorder': '#3a3d4eaa',
      }
    });
  }

  function setupThemeMenu(){
    if(!el.themeMenuTrigger || !el.themeMenu) return;

    // Añadir swatches a cada opción
    el.themeMenu.querySelectorAll('button[data-theme]').forEach(btn=>{
      const span = document.createElement('span');
      span.className = 'theme-swatch';
      const t = btn.getAttribute('data-theme');
      if(t==='matrix') span.style.background = 'linear-gradient(135deg,#0a0,#0f0)';
      else if(t==='monokai') span.style.background = 'linear-gradient(135deg,#f92672,#e6db74)';
      else if(t==='tokyo') span.style.background = 'linear-gradient(135deg,#7aa2f7,#bb9af7)';
      else if(t==='dracula') span.style.background = 'linear-gradient(135deg,#ff79c6,#bd93f9)';
      else if(t==='onedark') span.style.background = 'linear-gradient(135deg,#61afef,#c678dd)';
      else if(t==='night-owl') span.style.background = 'linear-gradient(135deg,#82aaff,#c792ea)';
      else if(t==='nord') span.style.background = 'linear-gradient(135deg,#88c0d0,#a3be8c)';
      else if(t==='vs-dark') span.style.background = 'linear-gradient(135deg,#2d2d30,#3c3c3c)';
      btn.prepend(span);
    });

    const triggerBtn = el.themeMenuTrigger.querySelector('button');
    triggerBtn?.addEventListener('click', ()=>{
      const isHidden = el.themeMenu.classList.contains('hidden');
      if(isHidden){
        el.themeMenu.classList.remove('hidden');
        if(gsapAvailable()){
          window.gsap.fromTo(el.themeMenu, {opacity:0, y:-4, scale:0.98}, {opacity:1, y:0, scale:1, duration:0.14, ease:'power1.out'});
        }
      } else {
        if(gsapAvailable()){
          window.gsap.to(el.themeMenu, {opacity:0, y:-3, scale:0.98, duration:0.12, ease:'power1.inOut', onComplete: ()=> el.themeMenu.classList.add('hidden') });
        } else {
          el.themeMenu.classList.add('hidden');
        }
      }
    });

    document.addEventListener('click', (e)=>{
      if(!el.themeMenu || el.themeMenu.classList.contains('hidden')) return;
      if(!el.themeMenu.contains(e.target) && !el.themeMenuTrigger.contains(e.target)){
        el.themeMenu.classList.add('hidden');
      }
    });

    el.themeMenu.querySelectorAll('button[data-theme]').forEach(btn=>{
      btn.addEventListener('click', ()=>{
        const theme = btn.getAttribute('data-theme');
        applyTheme(theme, {markActive:true});
        if(!el.themeMenu.classList.contains('hidden')){
          el.themeMenu.classList.add('hidden');
        }
        showToast(`Tema aplicado: ${theme}`);
      });
    });
  }

  // Cargar tema externo si es necesario y aplicarlo
  async function applyTheme(theme, opts={}){
    const externalThemes = {
      monokai: 'https://cdn.jsdelivr.net/npm/monaco-themes@0.4.3/themes/Monokai.json',
      tokyo: 'https://cdn.jsdelivr.net/npm/monaco-themes@0.4.3/themes/Tokyo%20Night.json',
      dracula: 'https://cdn.jsdelivr.net/npm/monaco-themes@0.4.3/themes/Dracula.json',
      onedark: 'https://cdn.jsdelivr.net/npm/monaco-themes@0.4.3/themes/One%20Dark%20Pro.json',
      'night-owl': 'https://cdn.jsdelivr.net/npm/monaco-themes@0.4.3/themes/Night%20Owl.json',
      nord: 'https://cdn.jsdelivr.net/npm/monaco-themes@0.4.3/themes/Nord.json',
      'solarized-dark': 'https://cdn.jsdelivr.net/npm/monaco-themes@0.4.3/themes/Solarized%20Dark.json',
      'github-dark': 'https://cdn.jsdelivr.net/npm/monaco-themes@0.4.3/themes/GitHub%20Dark.json',
      'ayu-mirage': 'https://cdn.jsdelivr.net/npm/monaco-themes@0.4.3/themes/Ayu%20Mirage.json',
    };
    if(externalThemes[theme] && !state.themeCache.get(theme)){
      try{
        const res = await fetch(externalThemes[theme]);
        const data = await res.json();
        // refuerzo de cursor/line highlight y paleta múltiple por tema
        const palettes = {
          monokai:   { acc:'#4ea1ff', kw:'#f92672', str:'#e6db74', num:'#ae81ff', fn:'#a6e22e', var:'#f8f8f2', tag:'#66d9ef', attr:'#a6e22e', val:'#e6db74', rx:'#fd971f' },
          tokyo:     { acc:'#7aa2f7', kw:'#bb9af7', str:'#9ece6a', num:'#ff9e64', fn:'#7dcfff', var:'#c0caf5', tag:'#7dcfff', attr:'#9ece6a', val:'#e0af68', rx:'#f7768e' },
          dracula:   { acc:'#ff79c6', kw:'#ff79c6', str:'#f1fa8c', num:'#bd93f9', fn:'#8be9fd', var:'#f8f8f2', tag:'#8be9fd', attr:'#50fa7b', val:'#f1fa8c', rx:'#ffb86c' },
          onedark:   { acc:'#61afef', kw:'#c678dd', str:'#98c379', num:'#d19a66', fn:'#61afef', var:'#e6e6e6', tag:'#61afef', attr:'#98c379', val:'#e5c07b', rx:'#e06c75' },
          'night-owl':{ acc:'#82aaff', kw:'#c792ea', str:'#ecc48d', num:'#f78c6c', fn:'#82aaff', var:'#d6deeb', tag:'#82aaff', attr:'#addb67', val:'#ecc48d', rx:'#f78c6c' },
          nord:      { acc:'#88c0d0', kw:'#b48ead', str:'#a3be8c', num:'#d08770', fn:'#88c0d0', var:'#e5e9f0', tag:'#88c0d0', attr:'#a3be8c', val:'#ebcb8b', rx:'#bf616a' },
          'vs-dark': { acc:'#4ea1ff', kw:'#c586c0', str:'#ce9178', num:'#b5cea8', fn:'#4ea1ff', var:'#d4d4d4', tag:'#569cd6', attr:'#9cdcfe', val:'#ce9178', rx:'#d16969' },
          'solarized-dark': { acc:'#b58900', kw:'#859900', str:'#2aa198', num:'#6c71c4', fn:'#268bd2', var:'#eee8d5', tag:'#268bd2', attr:'#859900', val:'#2aa198', rx:'#cb4b16' },
          'github-dark': { acc:'#79c0ff', kw:'#ff7b72', str:'#a5d6ff', num:'#d2a8ff', fn:'#79c0ff', var:'#c9d1d9', tag:'#7ee787', attr:'#79c0ff', val:'#a5d6ff', rx:'#ffa657' },
          'ayu-mirage': { acc:'#f29e74', kw:'#d2a6ff', str:'#c2d94c', num:'#dfbfff', fn:'#73d0ff', var:'#cbccc6', tag:'#73d0ff', attr:'#c2d94c', val:'#f29e74', rx:'#ffad66' },
        };
        const p = palettes[theme] || palettes['vs-dark'];
        data.colors = Object.assign({}, data.colors || {}, {
          'editorCursor.foreground': p.acc,
          'editor.lineHighlightBackground': p.acc + '33',
          'editor.lineHighlightBorder': p.acc + '77',
        });
        const extraRules = [
          { token: 'keyword', foreground: p.kw.replace('#','') },
          { token: 'string', foreground: p.str.replace('#','') },
          { token: 'number', foreground: p.num.replace('#','') },
          { token: 'function', foreground: p.fn.replace('#','') },
          { token: 'method', foreground: p.fn.replace('#','') },
          { token: 'variable', foreground: p.var.replace('#','') },
          { token: 'constant', foreground: p.num.replace('#','') },
          { token: 'enum', foreground: p.tag.replace('#','') },
          { token: 'enumMember', foreground: p.var.replace('#','') },
          { token: 'parameter', foreground: p.var.replace('#','') },
          { token: 'property', foreground: p.attr.replace('#','') },
          { token: 'namespace', foreground: p.tag.replace('#','') },
          { token: 'typeParameter', foreground: p.tag.replace('#','') },
          { token: 'module', foreground: p.tag.replace('#','') },
          { token: 'tag', foreground: p.tag.replace('#','') },
          { token: 'attribute.name', foreground: p.attr.replace('#','') },
          { token: 'attribute.value', foreground: p.val.replace('#','') },
          { token: 'regexp', foreground: p.rx.replace('#','') },
        ];
        data.rules = (data.rules || []).concat(extraRules);
        monaco.editor.defineTheme(theme, data);
        state.themeCache.set(theme, true);
      }catch(e){ console.warn('No se pudo cargar el tema', theme, e); }
    }
    try{ monaco.editor.setTheme(theme); }catch(e){}
    localStorage.setItem('mini_editor_theme', theme);
    if(opts.markActive){ setActiveThemeButton(theme); }
    // actualizar preview visual
    if(el.themePreview){
      el.themePreview.className = 'theme-preview theme-' + theme.replace(/\s+/g,'-');
      // set variables for preview colors
      const pv = el.themePreview.style;
      // Try to map from palettes if available
      const palettes = {
        matrix:   { kw:'#8cff5a', str:'#ffe38a', fn:'#d8d8d8', num:'#66ffcc', rx:'#7de3b3', tag:'#33ff66', attr:'#8cff5a', val:'#ffe38a', var:'#d8d8d8', prop:'#7de3ff', cm:'#3f6f3f' },
        monokai:   { kw:'#f92672', str:'#e6db74', fn:'#a6e22e', num:'#ae81ff', rx:'#fd971f', tag:'#66d9ef', attr:'#a6e22e', val:'#e6db74', var:'#f8f8f2', prop:'#a6e22e', cm:'#75715e' },
        tokyo:     { kw:'#bb9af7', str:'#9ece6a', fn:'#7dcfff', num:'#ff9e64', rx:'#f7768e', tag:'#7dcfff', attr:'#9ece6a', val:'#e0af68', var:'#c0caf5', prop:'#9ece6a', cm:'#565f89' },
        dracula:   { kw:'#ff79c6', str:'#f1fa8c', fn:'#8be9fd', num:'#bd93f9', rx:'#ffb86c', tag:'#8be9fd', attr:'#50fa7b', val:'#f1fa8c', var:'#f8f8f2', prop:'#50fa7b', cm:'#6272a4' },
        onedark:   { kw:'#c678dd', str:'#98c379', fn:'#61afef', num:'#d19a66', rx:'#e06c75', tag:'#61afef', attr:'#98c379', val:'#e5c07b', var:'#e6e6e6', prop:'#98c379', cm:'#5c6370' },
        'night-owl':{ kw:'#c792ea', str:'#ecc48d', fn:'#82aaff', num:'#f78c6c', rx:'#f78c6c', tag:'#82aaff', attr:'#addb67', val:'#ecc48d', var:'#d6deeb', prop:'#addb67', cm:'#5f7e97' },
        nord:      { kw:'#b48ead', str:'#a3be8c', fn:'#88c0d0', num:'#d08770', rx:'#bf616a', tag:'#88c0d0', attr:'#a3be8c', val:'#ebcb8b', var:'#e5e9f0', prop:'#a3be8c', cm:'#616e7c' },
        'vs-dark': { kw:'#c586c0', str:'#ce9178', fn:'#4ea1ff', num:'#b5cea8', rx:'#d16969', tag:'#569cd6', attr:'#9cdcfe', val:'#ce9178', var:'#d4d4d4', prop:'#9cdcfe', cm:'#6a9955' },
        'solarized-dark': { kw:'#859900', str:'#2aa198', fn:'#268bd2', num:'#6c71c4', rx:'#cb4b16', tag:'#268bd2', attr:'#859900', val:'#2aa198', var:'#eee8d5', prop:'#859900', cm:'#586e75' },
        'github-dark': { kw:'#ff7b72', str:'#a5d6ff', fn:'#79c0ff', num:'#d2a8ff', rx:'#ffa657', tag:'#7ee787', attr:'#79c0ff', val:'#a5d6ff', var:'#c9d1d9', prop:'#79c0ff', cm:'#8b949e' },
        'ayu-mirage': { kw:'#d2a6ff', str:'#c2d94c', fn:'#73d0ff', num:'#dfbfff', rx:'#ffad66', tag:'#73d0ff', attr:'#c2d94c', val:'#f29e74', var:'#cbccc6', prop:'#c2d94c', cm:'#5c6773' },
      };
      const pvPal = palettes[theme] || palettes['vs-dark'];
      for(const [k,v] of Object.entries(pvPal)){
        pv.setProperty('--'+k, v);
      }
    }
  }

  function setActiveThemeButton(theme){
    if(!el.themeMenu) return;
    el.themeMenu.querySelectorAll('button[data-theme]').forEach(btn=>{
      if(btn.getAttribute('data-theme') === theme){
        btn.classList.add('active');
      } else {
        btn.classList.remove('active');
      }
    });
  }

  // Toggle Editor/Preview
  function showEditor(){
    state.viewMode = 'editor';
    el.workspace?.setAttribute('data-mode', 'editor');
    el.mainPanels?.classList.remove('split');
    el.editor?.classList.remove('hidden');
    el.preview?.classList.add('hidden');
    el.btnShowEditor?.classList.add('active');
    el.btnShowPreview?.classList.remove('active');
    el.btnSplitView?.classList.remove('active');
    setTimeout(()=> state.editor?.layout(), 0);
    updateStatusBar();
    if(gsapAvailable()){
      window.gsap.fromTo(el.editor, {opacity:0, y:4}, {opacity:1, y:0, duration:0.18, ease:'power1.out'});
    }
  }
  function showPreview(){
    state.viewMode = 'preview';
    el.workspace?.setAttribute('data-mode', 'preview');
    el.mainPanels?.classList.remove('split');
    el.preview?.classList.remove('hidden');
    el.editor?.classList.add('hidden');
    el.btnShowPreview?.classList.add('active');
    el.btnShowEditor?.classList.remove('active');
    el.btnSplitView?.classList.remove('active');
    updateStatusBar();
    if(gsapAvailable()){
      window.gsap.fromTo(el.preview, {opacity:0, y:4}, {opacity:1, y:0, duration:0.18, ease:'power1.out'});
    }
  }
  function showSplit(){
    state.viewMode = 'split';
    el.workspace?.setAttribute('data-mode', 'split');
    el.mainPanels?.classList.add('split');
    el.editor?.classList.remove('hidden');
    el.preview?.classList.remove('hidden');
    el.btnSplitView?.classList.add('active');
    el.btnShowEditor?.classList.remove('active');
    el.btnShowPreview?.classList.remove('active');
    applySplitRatio(state.splitRatio);
    setTimeout(()=> state.editor?.layout(), 0);
    if(!state.autoRun){
      setStatusMessage('Vista dividida activa', { timeout: 2200 });
    }
    if(state.autoRun){ runProject(false); } else { updateStatusBar(); }
    if(gsapAvailable()){
      window.gsap.fromTo(el.preview, {opacity:0, y:4}, {opacity:1, y:0, duration:0.18, ease:'power1.out'});
    }
  }

  el.btnShowEditor?.addEventListener('click', showEditor);
  el.btnShowPreview?.addEventListener('click', showPreview);
  el.btnSplitView?.addEventListener('click', showSplit);

  // Iniciar
  initMonaco();
})();
