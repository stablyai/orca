/** A small MCP App view for fixtures: it speaks the protocol by hand and shows what it was told. */
export const MCP_APP_VIEW_FIXTURE_HTML = `<body>
<style>
  body { margin: 0; padding: 12px; font: 13px/1.4 var(--font-sans, system-ui); color: var(--color-text-primary, #222); background: var(--color-background-primary, #fff); }
  h1 { font-size: 14px; margin: 0 0 6px; }
  button { font: inherit; margin: 0 4px 4px 0; padding: 2px 8px; border: 1px solid var(--color-border-primary, #999); border-radius: 6px; background: var(--color-background-secondary, #eee); color: inherit; }
  #log { margin: 6px 0 0; color: var(--color-text-secondary, #666); white-space: pre-wrap; }
</style>
<h1 id="label">Waiting for input…</h1>
<p>Count: <strong id="count">–</strong> · <span id="mode">inline</span> · <span id="theme"></span></p>
<p>
  <button id="add">+1</button>
  <button id="tell">Tell the agent</button>
  <button id="save">Save context</button>
  <button id="full">Fullscreen</button>
  <button id="float">Float</button>
  <button id="inline">Inline</button>
</p>
<p id="log"></p>
<script>
  var nextId = 1, waiting = {}
  function post(message) { message.jsonrpc = '2.0'; parent.postMessage(message, '*') }
  function request(method, params) {
    return new Promise(function (resolve, reject) {
      var id = nextId++
      waiting[id] = { resolve: resolve, reject: reject }
      post({ id: id, method: method, params: params })
    })
  }
  function show(id, text) { document.getElementById(id).textContent = text }
  function log(line) { var el = document.getElementById('log'); el.textContent += (el.textContent ? '\\n' : '') + line }
  function count(result) {
    if (result && result.structuredContent) show('count', String(result.structuredContent.count))
  }
  function applyContext(context) {
    if (!context) return
    if (context.displayMode) show('mode', context.displayMode)
    if (context.theme) show('theme', context.theme)
    var variables = context.styles && context.styles.variables
    for (var name in variables || {}) document.documentElement.style.setProperty(name, variables[name])
  }
  function reportSize() {
    post({ method: 'ui/notifications/size-changed', params: { width: document.body.offsetWidth, height: document.body.offsetHeight } })
  }
  window.addEventListener('message', function (event) {
    var data = event.data
    if (data && data.fixturePress) { document.getElementById(data.fixturePress).click(); return }
    if (!data || data.jsonrpc !== '2.0') return
    if (data.id !== undefined && !data.method) {
      var pending = waiting[data.id]
      delete waiting[data.id]
      if (pending) data.error ? pending.reject(data.error) : pending.resolve(data.result)
      return
    }
    if (data.method === 'ui/notifications/tool-input') show('label', String((data.params.arguments || {}).label || 'Counter'))
    if (data.method === 'ui/notifications/tool-result') count(data.params)
    if (data.method === 'ui/notifications/tool-cancelled') show('count', 'cancelled')
    if (data.method === 'ui/notifications/host-context-changed') applyContext(data.params)
    if (data.method === 'ui/resource-teardown') post({ id: data.id, result: {} })
    reportSize()
  })
  function mode(next) {
    request('ui/request-display-mode', { mode: next }).then(function (answer) { show('mode', answer.mode); reportSize() })
  }
  document.getElementById('add').onclick = function () {
    request('tools/call', { name: 'add_to_counter', arguments: { by: 1 } }).then(count, function (error) { log('call failed: ' + error.message) }).then(reportSize)
  }
  document.getElementById('tell').onclick = function () {
    request('ui/message', { role: 'user', content: [{ type: 'text', text: 'Explain this counter.' }] }).then(function (answer) { log(answer.isError ? 'message declined' : 'message sent'); reportSize() })
  }
  document.getElementById('save').onclick = function () {
    request('ui/update-model-context', { content: [{ type: 'text', text: 'The counter shows ' + document.getElementById('count').textContent + '.' }] }).then(function () { log('context saved'); reportSize() })
  }
  document.getElementById('full').onclick = function () { mode('fullscreen') }
  document.getElementById('float').onclick = function () { mode('pip') }
  document.getElementById('inline').onclick = function () { mode('inline') }
  try { localStorage.setItem('fixture', '1'); log('storage: ' + localStorage.getItem('fixture')) } catch (error) { log('storage threw') }
  request('ui/initialize', {
    protocolVersion: '2026-01-26',
    appInfo: { name: 'fixture-counter', version: '1.0.0' },
    appCapabilities: { availableDisplayModes: ['inline', 'fullscreen', 'pip'] }
  }).then(function (result) {
    applyContext(result.hostContext)
    post({ method: 'ui/notifications/initialized' })
    reportSize()
  })
</script>
</body>`
