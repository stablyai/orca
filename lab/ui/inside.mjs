/* oxlint-disable no-console, no-await-in-loop -- lab only: reads live objects of the app and the server when a terminal freezes */
import { execFileSync } from 'node:child_process'
const WALK = String.raw`function (wanted) {
  const out = {}
  const seen = new Set()
  const dump = (o, d) => {
    if (o === null || typeof o === 'number' || typeof o === 'boolean' || o === undefined) return o === undefined ? 'undefined' : o
    if (typeof o === 'string') return o.length > 160 ? o.length + ' chars …' + o.slice(-120) : o
    if (typeof o === 'function') return undefined
    if (typeof o !== 'object') return String(o)
    if (typeof Node !== 'undefined' && typeof window !== 'undefined' && o instanceof Node) return 'dom'
    if (ArrayBuffer.isView(o)) return 'bytes ' + o.byteLength
    if (Array.isArray(o)) return d <= 0 ? 'array ' + o.length : { length: o.length, last: dump(o.at(-1), d - 1) }
    if (o instanceof Map || o instanceof Set) return 'size ' + o.size
    if (d <= 0) return '{}'
    const r = {}
    for (const k of Object.keys(o)) { try { const v = dump(o[k], d - 1); if (v !== undefined) r[k] = v } catch (e) { r[k] = 'threw' } }
    return r
  }
  for (const o of this) {
    for (const [name, keys, depth] of wanted) {
      let hit = false
      try { hit = keys.every((k) => Object.hasOwn(o, k)) } catch {}
      if (!hit || seen.has(o)) continue
      seen.add(o)
      const r = dump(o, depth)
      try {
        const b = o.pane?.terminal?.buffer?.active
        if (b) r.lastLines = Array.from({ length: 3 }, (_, i) => b.getLine(b.baseY + b.cursorY - i)?.translateToString(true))
      } catch {}
      ;(out[name] ??= []).push(r)
    }
  }
  return JSON.stringify(out)
}`
export async function look(send, wanted) {
  const proto = await send('Runtime.evaluate', { expression: 'Object.prototype' })
  const all = await send('Runtime.queryObjects', { prototypeObjectId: proto.result.objectId })
  const r = await send('Runtime.callFunctionOn', {
    objectId: all.objects.objectId,
    functionDeclaration: WALK,
    arguments: [{ value: wanted }],
    returnByValue: true
  })
  await send('Runtime.releaseObject', { objectId: all.objects.objectId })
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 400))
  return JSON.parse(r.result.value)
}
export async function inApp(page) {
  const c = await page.context().newCDPSession(page)
  try {
    return await look(
      (m, a) => c.send(m, a),
      [
        ['stream', ['pendingAckBytes', 'expectedSeq'], 1],
        ['session', ['hiddenRestore', 'restoredSnapshot', 'reattachDeferral'], 3]
      ]
    )
  } finally {
    await c.detach()
  }
}
const REMOTE = `
const look = ${look.toString().replaceAll('WALK', 'WALK_')}
const WALK_ = ${JSON.stringify(WALK)}
const { execSync } = require('node:child_process')
;(async () => {
  const pid = execSync("ss -Hltnp 'sport = :6800'").toString().match(/pid=(\\d+)/)[1]
  process.kill(Number(pid), 'SIGUSR1')
  await new Promise((r) => setTimeout(r, 1500))
  const [t] = await (await fetch('http://127.0.0.1:9229/json')).json()
  const ws = new WebSocket(t.webSocketDebuggerUrl)
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = () => j(new Error('ws')) })
  let id = 0
  const wait = new Map()
  ws.onmessage = (m) => { const d = JSON.parse(m.data); const w = wait.get(d.id); if (w) { wait.delete(d.id); d.error ? w[1](new Error(d.error.message)) : w[0](d.result) } }
  const send = (method, params) => new Promise((r, j) => { wait.set(++id, [r, j]); ws.send(JSON.stringify({ id, method, params })) })
  console.log(JSON.stringify(await look(send, [
    ['stream', ['ackPendingOutput', 'ackInFlightBytes'], 2],
    ['connection', ['ackTotalInFlightBytes', 'streams'], 1],
    ['model', ['writeChain', 'outputSequence', 'emulator'], 1]
  ])))
  process.exit(0)
})().catch((e) => { console.log(JSON.stringify({ error: String(e) })); process.exit(0) })
`
export function inServer(container) {
  return JSON.parse(
    execFileSync('docker', ['exec', '-i', '-u', 'root', container, '/opt/labnode/node', '-'], {
      input: REMOTE,
      encoding: 'utf8',
      maxBuffer: 1 << 28,
      timeout: 60000
    })
  )
}
