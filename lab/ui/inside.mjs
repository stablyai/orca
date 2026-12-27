/* oxlint-disable no-console, no-await-in-loop, eslint/curly -- lab only: reads live objects of the app and the server when a terminal freezes */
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
async function all(send, proto) {
  const o = await send('Runtime.evaluate', { expression: proto })
  return (await send('Runtime.queryObjects', { prototypeObjectId: o.result.objectId })).objects
    .objectId
}
const call = (send, objectId, fn, ...args) =>
  send('Runtime.callFunctionOn', { objectId, functionDeclaration: fn, arguments: args })
export async function look(send, wanted, objectId) {
  const r = await send('Runtime.callFunctionOn', {
    objectId,
    functionDeclaration: WALK,
    arguments: [{ value: wanted }],
    returnByValue: true
  })
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 400))
  return JSON.parse(r.result.value)
}
// Maps only: listing every object crashes a renderer that just printed a million lines.
const STREAMS = `function () { const r = []; for (const m of this) { let n = 0; for (const v of m.values()) { if (n++ > 60) break; if (v && typeof v === 'object' && Object.hasOwn(v, 'pendingAckBytes') && Object.hasOwn(v, 'expectedSeq') && !r.includes(v)) r.push(v) } } return r }`
async function sessionOf(send, fn) {
  const queue = [fn]
  const seen = new Set()
  for (let steps = 0; queue.length && steps < 400; steps++) {
    const f = queue.shift()
    const props = await send('Runtime.getProperties', { objectId: f, ownProperties: true })
    const scopes = props.internalProperties?.find((x) => x.name === '[[Scopes]]')?.value.objectId
    if (!scopes) continue
    for (const s of (await send('Runtime.getProperties', { objectId: scopes, ownProperties: true }))
      .result) {
      if (!s.value?.objectId || !/^(Closure|Block|Local|With)/.test(s.value.description ?? ''))
        continue
      for (const v of (
        await send('Runtime.getProperties', { objectId: s.value.objectId, ownProperties: true })
      ).result) {
        const o = v.value
        if (!o?.objectId || (o.type !== 'object' && o.type !== 'function')) continue
        const kind = await send('Runtime.callFunctionOn', {
          objectId: o.objectId,
          functionDeclaration: `function () { try { if (typeof this === 'function') return 'f:' + this.toString().slice(0, 200); return Object.hasOwn(this, 'hiddenRestore') && Object.hasOwn(this, 'reattachDeferral') ? 'session' : typeof this.onReplayData === 'function' ? 'callbacks' : '' } catch { return '' } }`,
          returnByValue: true
        })
        const k = kind.result.value
        if (k === 'session') return o.objectId
        if (k === 'callbacks')
          queue.unshift(
            (await call(send, o.objectId, 'function () { return this.onReplayData }')).result
              .objectId
          )
        else if (k.startsWith('f:') && !seen.has(k) && steps < 60) {
          seen.add(k)
          queue.push(o.objectId)
        }
      }
    }
  }
  return null
}
export async function inApp(page) {
  const c = await page.context().newCDPSession(page)
  const send = (m, a) => c.send(m, a)
  try {
    const streams = (await call(send, await all(send, 'Map.prototype'), STREAMS)).result.objectId
    const out = await look(send, [['stream', ['pendingAckBytes'], 1]], streams)
    out.session = []
    for (let i = 0; i < (out.stream?.length ?? 0); i++) {
      const f = await call(send, streams, 'function (i) { return this[i].callbacks.onData }', {
        value: i
      })
      const id = await sessionOf(send, f.result.objectId)
      if (!id) {
        out.session.push('not found')
        continue
      }
      const one = await call(send, id, 'function () { return [this] }')
      const r = await look(send, [['session', ['hiddenRestore'], 2]], one.result.objectId)
      out.session.push({ terminal: out.stream[i].terminal, ...r.session?.[0] })
    }
    return out
  } finally {
    await c.detach().catch(() => {})
  }
}
const REMOTE = `
const all = ${all.toString()}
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
  ], await all(send, 'Object.prototype'))))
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
