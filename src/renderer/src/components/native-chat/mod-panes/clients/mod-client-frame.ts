// A mini-app's code runs in a worker inside a sandboxed frame: no DOM, network, storage or Orca
// origin, and a thread of its own that the frame can end. It sends out drawings as JSON text only.

const WORKER_SOURCE = String.raw`
const ID = 'client'
const FRAME_MS = 16
let api = null, early = {}, queued = false, rendering = false, scheduled = false, streak = 0
let posting = null, drawn = [], retired = []
const timers = new Map()
let nextTimer = 0
const send = message => self.postMessage(message)
const fault = error => {
  send({ type: 'fault', reason: String((error && error.message) || error).slice(0, 500) })
  self.close()
}
const guard = run => { try { return run() } catch (error) { fault(error) } }
const act = (kind, payload) => { api.stage(ID, kind, payload); return globalThis.__surface__.run() }
const handlesOf = (node, into) => {
  if (typeof node !== 'object' || node === null) return into
  if (typeof node.held === 'number') into.push(node.held)
  for (const child of node.children || []) handlesOf(child, into)
  return into
}
const render = () => guard(() => {
  queued = false; rendering = true; scheduled = false
  const tree = act('render')
  rendering = false
  streak = scheduled ? streak + 1 : 0
  if (streak >= 3) throw new Error('it redraws without end')
  send({ type: 'tree', tree, pointer: api.hasListener(ID, 'pointer'), key: api.hasListener(ID, 'key') })
  // A press may still come from the drawing before this one.
  api.dropHeld(ID, retired); retired = drawn; drawn = handlesOf(JSON.parse(tree), [])
})
const redraw = () => { if (!queued) { queued = true; setTimeout(render, FRAME_MS) } }
const host = {
  schedule: () => { scheduled = rendering; redraw() },
  post: (id, data) => {
    if (posting === null) setTimeout(() => { send({ type: 'post', data: posting }); posting = null }, FRAME_MS)
    posting = data
  },
  startTimer: (id, ms) => {
    const timer = ++nextTimer
    timers.set(timer, setInterval(() => guard(() => { streak = 0; act('tick', timer) }), Math.max(FRAME_MS, ms)))
    return timer
  },
  stopTimer: (id, timer) => { clearInterval(timers.get(timer)); timers.delete(timer) },
  fault: (id, reason) => fault(reason),
}
const start = async ({ runtime, entry, component, limits, props, view }) => {
  const surface = await import(runtime)
  globalThis.h = surface.h
  globalThis.Fragment = surface.Fragment
  api = surface.install(host, limits, undefined)
  const module = await import(entry)
  const latest = { props, view, ...early }
  early = null
  api.mount(ID, module[component], latest.props)
  apply(latest.view)
  render()
}
const apply = view => {
  api.resize(ID, view.columns, view.rows)
  api.setWindowFocused(ID, view.focused)
  api.setMotionReduced(ID, view.still)
}
self.onmessage = async ({ data }) => {
  try {
    if (data.type === 'start') await start(data)
    else if (early) {
      // Its modules are still loading: it starts with the newest of these.
      if (data.type === 'props' || data.type === 'view') early[data.type] = data[data.type]
    } else {
      streak = 0
      if (data.type === 'props') { api.setProps(ID, data.props); redraw() }
      else if (data.type === 'view') { apply(data.view); redraw() }
      else if (data.type === 'event') act(data.kind, data.payload)
    }
  } catch (error) { fault(error) }
  if (data.ack) send({ type: 'ack', ack: data.ack })
}
`

const FRAME_SOURCE = String.raw`
const START_MS = 10000, ANSWER_MS = 2000, BEAT_MS = 3000
let worker = null, nextAck = 0
const waiting = new Map()
const up = message => parent.postMessage(message, '*')
const end = reason => {
  worker?.terminate(); worker = null
  waiting.forEach(clearTimeout); waiting.clear()
  if (reason) up({ type: 'fault', reason })
}
const down = (message, ms = ANSWER_MS) => {
  if (!worker) return
  const ack = ++nextAck
  waiting.set(ack, setTimeout(() => end('it stopped answering'), ms))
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
onmessage = ({ data, source }) => {
  if (source !== parent) return
  if (data.type !== 'start') return down(data)
  if (worker) return
  try {
    const url = linked(data.files)
    const message = { ...data, files: undefined, runtime: url(data.runtime), entry: url(data.entry) }
    worker = new Worker(blobOf(${JSON.stringify(WORKER_SOURCE)}))
    worker.onerror = event => end(event.message || 'it could not start')
    worker.onmessage = ({ data }) => {
      if (data?.type !== 'ack') return up(data)
      clearTimeout(waiting.get(data.ack)); waiting.delete(data.ack)
    }
    down(message, START_MS)
    setInterval(() => waiting.size === 0 && down({ type: 'beat' }), BEAT_MS)
  } catch (error) { end(String(error.message || error)) }
}
up({ type: 'ready' })
`

export const MOD_CLIENT_FRAME = `<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' blob:; worker-src blob:">
<script>${FRAME_SOURCE.replaceAll('</', '<\\/')}</script>`
