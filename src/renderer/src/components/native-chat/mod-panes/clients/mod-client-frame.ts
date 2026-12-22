// A mod's mini-apps run in a worker inside a sandboxed frame: no DOM, network, storage or Orca
// origin, and a thread of their own that the frame can end. They send out drawings as JSON text only.

const WORKER_SOURCE = String.raw`
const FRAME_MS = 16, START_MS = 10000
let api = null, loading = null, nextTimer = 0
const running = new Map()
const send = message => self.postMessage(message)
const end = id => {
  const one = running.get(id)
  if (!one) return
  running.delete(id)
  one.timers.forEach(clearInterval)
  api?.unmount?.(id)
}
const fault = (id, error) => {
  if (!running.has(id)) return
  end(id)
  send({ type: 'fault', id, reason: String((error && error.message) || error).slice(0, 500) })
}
const guard = (id, run) => { try { return run() } catch (error) { fault(id, error) } }
const act = (id, kind, payload) => { api.stage(id, kind, payload); return globalThis.__surface__.run() }
const handlesOf = (node, into) => {
  if (typeof node !== 'object' || node === null) return into
  if (typeof node.held === 'number') into.push(node.held)
  for (const child of node.children || []) handlesOf(child, into)
  return into
}
const render = id => guard(id, () => {
  const one = running.get(id)
  if (!one) return
  one.queued = false; one.rendering = true; one.scheduled = false
  const tree = act(id, 'render')
  one.rendering = false
  one.streak = one.scheduled ? one.streak + 1 : 0
  if (one.streak >= 3) throw new Error('it redraws without end')
  send({ type: 'tree', id, tree, pointer: api.hasListener(id, 'pointer'), key: api.hasListener(id, 'key') })
  // A press may still come from the drawing before this one.
  api.dropHeld(id, one.retired); one.retired = one.drawn; one.drawn = handlesOf(JSON.parse(tree), [])
})
const redraw = one => { if (!one.queued) { one.queued = true; setTimeout(render, FRAME_MS, one.id) } }
const host = {
  schedule: id => {
    const one = running.get(id)
    if (one) { one.scheduled = one.rendering; redraw(one) }
  },
  post: (id, data) => {
    const one = running.get(id)
    if (!one) return
    if (one.posting === null) setTimeout(() => { send({ type: 'post', id, data: one.posting }); one.posting = null }, FRAME_MS)
    one.posting = data
  },
  startTimer: (id, ms) => {
    const timer = ++nextTimer
    const one = running.get(id)
    one?.timers.set(timer, setInterval(() => guard(id, () => { one.streak = 0; act(id, 'tick', timer) }), Math.max(FRAME_MS, ms)))
    return timer
  },
  stopTimer: (id, timer) => {
    const timers = running.get(id)?.timers
    clearInterval(timers?.get(timer)); timers?.delete(timer)
  },
  fault,
}
const load = async ({ runtime, limits }) => {
  const surface = await import(runtime)
  globalThis.h = surface.h
  globalThis.Fragment = surface.Fragment
  api = surface.install(host, limits, undefined)
}
const start = async ({ id, entry, component, props, view }) => {
  const one = { id, early: {}, queued: false, rendering: false, scheduled: false, streak: 0, posting: null, drawn: [], retired: [], timers: new Map() }
  running.set(id, one)
  await loading
  const module = await import(entry)
  if (running.get(id) !== one) return
  const latest = { props, view, ...one.early }
  one.early = null
  api.mount(id, module[component], latest.props)
  apply(id, latest.view)
  render(id)
}
const late = () => new Promise((_, refuse) => setTimeout(refuse, START_MS, new Error('it took too long to start')))
const apply = (id, view) => {
  api.resize(id, view.columns, view.rows)
  api.setWindowFocused(id, view.focused)
  api.setMotionReduced(id, view.still)
}
const take = async data => {
  if (data.type === 'load') return void (await (loading = load(data)))
  if (data.type === 'start') return void (await Promise.race([start(data), late()]))
  if (data.type === 'end') return end(data.id)
  const one = running.get(data.id)
  if (!one) return
  if (one.early) {
    // Its modules are still loading: it starts with the newest of these.
    if (data.type === 'props' || data.type === 'view') one.early[data.type] = data[data.type]
    return
  }
  one.streak = 0
  if (data.type === 'props') { api.setProps(one.id, data.props); redraw(one) }
  else if (data.type === 'view') { apply(one.id, data.view); redraw(one) }
  else if (data.type === 'event') act(one.id, data.kind, data.payload)
}
self.onmessage = async ({ data }) => {
  try { await take(data) } catch (error) { fault(data.id, error) }
  send({ type: 'ack', ack: data.ack })
}
`

const FRAME_SOURCE = String.raw`
const START_MS = 12000, ANSWER_MS = 2000, BEAT_MS = 3000
// Far past what many mini-apps redrawing every frame send.
const MAX_SENT = 5000, SENT_MS = 1000, MAX_CHARS = 200000, MAX_ID = 64
let sent = 0, sentSince = 0
let worker = null, url = null, nextAck = 0, watch = null, allowed = 0
const waiting = new Map()
const up = message => parent.postMessage(message, '*')
const end = reason => {
  worker?.terminate(); worker = null
  clearTimeout(watch); waiting.clear()
  up({ type: 'ended', reason })
}
// Any answer is progress: many mini-apps share the thread, and each waits its turn.
const watchFor = ms => {
  clearTimeout(watch)
  allowed = ms
  watch = ms === 0 ? null : setTimeout(() => end('it stopped answering'), ms)
}
const down = (message, ms = ANSWER_MS) => {
  if (!worker) return
  const ack = ++nextAck
  waiting.set(ack, ms)
  if (ms > allowed) watchFor(ms)
  worker.postMessage({ ...message, ack })
}
const blobOf = source => URL.createObjectURL(new Blob([source], { type: 'text/javascript' }))
const IMPORT = /(\bfrom\s*|\bimport\s*\(?\s*)(["'])([^"']+)\2/g
const linked = files => {
  const sources = new Map(files.map(file => [file.key, file.source]))
  const urls = new Map()
  const link = (key, above) => {
    if (urls.has(key)) return urls.get(key)
    if (above.includes(key)) throw new Error('its modules import each other in a circle')
    const source = sources.get(key).replace(IMPORT, (whole, lead, quote, name) =>
      sources.has(name) ? lead + quote + link(name, [...above, key]) + quote : whole)
    urls.set(key, blobOf(source))
    return urls.get(key)
  }
  return key => link(key, [])
}
// The worker is the mod's: what it sends is bounded and rebuilt here, before it reaches the chat.
const floods = () => {
  const now = performance.now()
  if (now - sentSince > SENT_MS) { sentSince = now; sent = 0 }
  return ++sent > MAX_SENT
}
const relay = ({ type, id, tree, data, pointer, key, reason }) => {
  if (typeof id !== 'string' || id.length > MAX_ID) return
  const text = type === 'tree' ? tree : type === 'post' ? data : type === 'fault' ? reason : null
  if (typeof text !== 'string') return
  if (text.length > MAX_CHARS) return up({ type: 'fault', id, reason: 'it drew or sent too much' })
  if (type === 'tree') up({ type, id, tree, pointer: pointer === true, key: key === true })
  else up(type === 'post' ? { type, id, data } : { type, id, reason })
}
const load = data => {
  url = linked(data.files)
  const runtime = url(data.runtime)
  worker = new Worker(blobOf(${JSON.stringify(WORKER_SOURCE)}))
  worker.onerror = event => end(event.message || 'it could not start')
  worker.onmessage = ({ data }) => {
    if (floods()) return end('it sent too much')
    if (typeof data !== 'object' || data === null) return
    if (data.type !== 'ack') return relay(data)
    if (!waiting.delete(data.ack)) return
    watchFor(Math.max(0, ...waiting.values()))
  }
  down({ type: 'load', runtime, limits: data.limits }, START_MS)
  setInterval(() => waiting.size === 0 && down({ type: 'beat' }), BEAT_MS)
}
onmessage = ({ data, source }) => {
  if (source !== parent) return
  if (data.type === 'load') {
    try { load(data) } catch (error) { end(String(error.message || error)) }
  } else if (data.type === 'start') {
    try { down({ ...data, entry: url(data.entry) }, START_MS) }
    catch (error) { up({ type: 'fault', id: data.id, reason: String(error.message || error) }) }
  } else down(data)
}
up({ type: 'ready' })
`

export const MOD_CLIENT_FRAME = `<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' blob:; worker-src blob:">
<script>${FRAME_SOURCE.replaceAll('</', '<\\/')}</script>`
