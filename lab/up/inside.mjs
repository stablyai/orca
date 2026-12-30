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
// Runtime.queryObjects crashes this renderer, so start from the pane's React ref and follow function scopes.
const TRANSPORTS = `(() => {
  const el = [...document.querySelectorAll('.xterm')].find((e) => e.checkVisibility())
  let node = el
  let fiber = null
  while (node && !fiber) { const k = Object.keys(node).find((x) => x.startsWith('__reactFiber$')); fiber = k ? node[k] : null; node = node.parentElement }
  const found = []
  const good = (m) => m instanceof Map && m.size > 0 && [...m.values()].every((v) => v && typeof v.getPtyId === 'function')
  const visit = (v, d) => {
    if (!v || typeof v !== 'object' || d > 3) return
    if (good(v)) { for (const t of v.values()) if (!found.includes(t)) found.push(t); return }
    if (Array.isArray(v) || Object.getPrototypeOf(v) === Object.prototype) for (const k of Object.keys(v)) { try { visit(v[k], d + 1) } catch {} }
  }
  for (let i = 0; fiber && i < 80 && !found.length; i++, fiber = fiber.return) {
    visit(fiber.memoizedProps, 1)
    for (let h = fiber.memoizedState, n = 0; h && n < 400 && 'next' in h; h = h.next, n++) visit(h.memoizedState, 1)
  }
  return found
})()`
const KIND = `function () { try {
  if (typeof this === 'function') return 'f:' + this.toString().slice(0, 300)
  if (Object.hasOwn(this, 'hiddenRestore') && Object.hasOwn(this, 'reattachDeferral')) return 'session'
  if (Object.hasOwn(this, 'structuralReplayCoordinator') && Object.hasOwn(this, 'cacheKey') && Object.hasOwn(this, 'pane')) return 'session'
  if (Object.hasOwn(this, 'pendingAckBytes') && Object.hasOwn(this, 'expectedSeq')) return 'stream'
  if (typeof Node !== 'undefined' && this instanceof Node) return ''
  const n = Object.values(this).filter((v) => typeof v === 'function').length
  return n > 0 && n < 120 ? 'o:' + Object.keys(this).join().slice(0, 300) : ''
} catch { return '' } }`
async function follow(send, first) {
  const queue = [first]
  const seen = new Set()
  const got = {}
  const props = async (id) =>
    await send('Runtime.getProperties', { objectId: id, ownProperties: true })
  const admit = async (o) => {
    if (!o?.objectId || (o.type !== 'object' && o.type !== 'function')) return
    const k = (
      await send('Runtime.callFunctionOn', {
        objectId: o.objectId,
        functionDeclaration: KIND,
        returnByValue: true
      })
    ).result.value
    if (!k || seen.has(k)) return
    if (k === 'session' || k === 'stream') {
      got[k] ??= o.objectId
      return
    }
    seen.add(k)
    queue.push(o.objectId)
  }
  for (let steps = 0; queue.length && steps < 700 && !(got.session && got.stream); steps++) {
    const { result, internalProperties } = await props(queue.shift())
    const scopes = internalProperties?.find((x) => x.name === '[[Scopes]]')?.value.objectId
    if (scopes) {
      for (const s of (await props(scopes)).result) {
        if (!s.value?.objectId || !/^(Closure|Block|Local|With)/.test(s.value.description ?? ''))
          continue
        for (const v of (await props(s.value.objectId)).result) await admit(v.value)
      }
    } else for (const v of result) if (v.value?.type === 'function') await admit(v.value)
  }
  return got
}
export async function inApp(page) {
  const c = await page.context().newCDPSession(page)
  const send = (m, a) => c.send(m, a)
  const one = async (id, keys, depth) => {
    if (!id) return 'not found'
    const l = await call(send, id, 'function () { return [this] }')
    return (await look(send, [['x', keys, depth]], l.result.objectId)).x?.[0]
  }
  try {
    const t = await send('Runtime.evaluate', { expression: TRANSPORTS })
    const list = (
      await send('Runtime.getProperties', { objectId: t.result.objectId, ownProperties: true })
    ).result.filter((x) => /^\d+$/.test(x.name))
    const out = { transports: list.length, panes: [] }
    for (const x of list.slice(0, 3)) {
      const got = await follow(send, x.value.objectId)
      out.panes.push({
        stream: await one(got.stream, ['pendingAckBytes'], 1),
        session: await one(got.session, ['hiddenRestore'], 2)
      })
    }
    return out
  } finally {
    await c.detach().catch(() => {})
  }
}
const TRACE = `function (fix, stream) {
  const s = this
  const t = s.pane.terminal
  const log = (globalThis.__order = [])
  const nums = (d) => { const m = String(d).match(/(\\d+)\\r?\\n/g); return m ? [parseInt(m[0]), parseInt(m.at(-1))] : String(d).slice(-24) }
  const add = (...a) => { log.push([Math.round(performance.now()), ...a]); if (log.length > 900) log.splice(0, 300) }
  if (s.__traced) return 'again'
  s.__traced = true
  const wrap = (o, k, f) => { const was = o[k]; o[k] = function (...a) { f(...a); return was.apply(this, a) } }
  let newest = -1
  if (fix && stream) {
    let target = stream.snapshotTarget
    Object.defineProperty(stream, 'snapshotTarget', { configurable: true, enumerable: true, get: () => target, set: (v) => {
      const pushed = v === 'request' && typeof stream.snapshotInfo?.requestId !== 'number'
      if (pushed) add('pushed image kept apart from our request')
      target = pushed ? 'recovery' : v
    } })
  }
  wrap(s, 'replayDataCallback', (d, m) => {
    if (typeof m?.snapshotSeq === 'number') newest = Math.max(newest, m.snapshotSeq)
    add('image arrives', m?.snapshotSeq ?? null, d.length, nums(d))
    const q = s.reattachDeferral.queue
    if (fix && q && typeof m?.snapshotSeq === 'number') {
      const kept = q.takeAll().filter((c) => { const covered = typeof c.meta?.seq === 'number' && c.meta.seq <= m.snapshotSeq; if (covered) { add('covered, dropped', c.meta.seq); c.ackCredit?.() } return !covered })
      for (const c of kept) q.enqueue(c)
    }
  })
  let making = null
  const apply = s.applyMainBufferSnapshot
  s.applyMainBufferSnapshot = function (snap) { add('own repaint asked', snap.seq ?? null); making = snap; try { return apply.apply(this, arguments) } finally { making = null } }
  const c = s.structuralReplayCoordinator
  const run = c.run
  c.run = function (f, o) {
    const snap = making
    if (!snap) return run.call(this, f, o)
    return run.call(this, () => { if (fix && typeof snap.seq === 'number' && snap.seq < newest) { add('own repaint is older, skipped', snap.seq, newest); return } return f() }, o)
  }
  wrap(s, 'dataCallback', (d, m) => add(s.reattachDeferral.active ? 'live, held' : 'live', m?.seq ?? null, d.length, nums(d)))
  wrap(s, 'markHiddenOutputRestoreAfterGap', () => add('restore: gap'))
  wrap(s, 'markHiddenOutputRestoreNeeded', () => add('restore: needed'))
  wrap(s, 'noteHiddenOutputRestoreFloodBackpressure', () => add('restore: later'))
  wrap(t, 'write', (d) => add('write', d.length, nums(d)))
  wrap(t, 'resize', (c, r) => add('resize', c, r))
  return 'traced'
}`
export async function trace(page, fix) {
  const c = await page.context().newCDPSession(page)
  const send = (m, a) => c.send(m, a)
  try {
    const t = await send('Runtime.evaluate', { expression: TRANSPORTS })
    const list = (
      await send('Runtime.getProperties', { objectId: t.result.objectId, ownProperties: true })
    ).result.filter((x) => /^\d+$/.test(x.name))
    const got = await follow(send, list.at(-1).value.objectId)
    if (!got.session) return 'no session'
    return (
      (
        await call(
          send,
          got.session,
          TRACE,
          { value: fix },
          got.stream ? { objectId: got.stream } : { value: null }
        )
      ).result.value + (got.stream ? '' : ' without stream')
    )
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

const METER = `function () {
  const s = this, t = s.pane.terminal, rows = t.element.querySelector('.xterm-rows')
  const m = (globalThis.__meter = { on: false })
  m.start = () => Object.assign(m, { on: true, images: 0, pushed: 0, asked: 0, back: 0, blank: 0, gap: 0, gapFed: 0, last: performance.now(), fed: 0, top: 0, seen: false })
  m.stop = () => { m.on = false; const { images, pushed, asked, back, blank, gap, gapFed } = m; return { images, pushed, asked, back, blank, gap: Math.round(gap), gapFed: Math.round(gapFed) } }
  const wrap = (o, k, f) => { const was = o[k]; o[k] = function (...a) { if (m.on) f(...a); return was.apply(this, a) } }
  wrap(t, 'write', (d) => { m.fed++; if (typeof d === 'string' && d.includes('\\x1b[3J')) m.images++ })
  wrap(s, 'replayDataCallback', () => m.pushed++)
  wrap(s, 'applyMainBufferSnapshot', () => m.asked++)
  new MutationObserver(() => {
    if (!m.on) return
    const now = performance.now(), g = now - m.last
    // The first number on screen starts the clock: before it the shell only echoes the command.
    if (m.seen) { m.gap = Math.max(m.gap, g); if (m.fed > 1) m.gapFed = Math.max(m.gapFed, g) }
    m.last = now; m.fed = 0
  }).observe(rows, { childList: true, subtree: true, characterData: true })
  const tick = () => {
    if (m.on) {
      const lines = rows.innerText.split('\\n').map((l) => l.trim()).filter(Boolean)
      if (!lines.length) m.blank++
      const n = lines.findLast((l) => /^\\d+$/.test(l))
      if (n && !lines.at(-1).includes('done-')) { m.seen = true; if (+n < m.top) m.back++; m.top = +n }
    }
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
  return 'measuring'
}`
/** Counts painted images and still periods in the visible terminal. */
export async function meter(page) {
  const c = await page.context().newCDPSession(page)
  const send = (m, a) => c.send(m, a)
  try {
    const t = await send('Runtime.evaluate', { expression: TRANSPORTS })
    const list = (
      await send('Runtime.getProperties', { objectId: t.result.objectId, ownProperties: true })
    ).result.filter((x) => /^\d+$/.test(x.name))
    const got = await follow(send, list.at(-1).value.objectId)
    if (!got.session) throw new Error('no session to measure')
    const r = await call(send, got.session, METER)
    if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 400))
    return r.result.value
  } finally {
    await c.detach().catch(() => {})
  }
}
const DUMP = `function () {
  const t = this.pane.terminal, b = t.buffer.active, out = [], c = b.getNullCell()
  for (let y = 0; y < b.length; y++) {
    const l = b.getLine(y); let s = '', st = '', prev = ''
    for (let x = 0; x < t.cols; x++) {
      const k = l.getCell(x, c); if (!k) break
      const ch = k.getChars(); if (k.getWidth() === 0) continue
      const a = [k.getFgColorMode(), k.getFgColor(), k.getBgColorMode(), k.getBgColor(), k.isBold() ? 1 : 0, k.isItalic() ? 1 : 0, k.isUnderline() ? 1 : 0, k.isInverse() ? 1 : 0, k.isDim() ? 1 : 0, k.isStrikethrough() ? 1 : 0, k.isInvisible() ? 1 : 0].join()
      if (a !== prev) { st += '|' + x + ':' + a; prev = a }
      s += ch || ' '
    }
    out.push([s.trimEnd(), st, l.isWrapped ? 1 : 0])
  }
  while (out.length && !out.at(-1)[0] && out.length > b.baseY + b.cursorY + 1) out.pop()
  return JSON.stringify({ type: b.type, cols: t.cols, rows: t.rows, x: b.cursorX, y: b.cursorY, base: b.baseY, lines: out })
}`
/** [time, lines held, first number, last number] of the visible terminal, without reading its cells. */
export async function terminalLines(page) {
  const c = await page.context().newCDPSession(page)
  const send = (m, a) => c.send(m, a)
  try {
    const t = await send('Runtime.evaluate', { expression: TRANSPORTS })
    const list = (
      await send('Runtime.getProperties', { objectId: t.result.objectId, ownProperties: true })
    ).result.filter((x) => /^\d+$/.test(x.name))
    if (!list.length) throw new Error('no transport')
    const got = await follow(send, list.at(-1).value.objectId)
    if (!got.session) throw new Error('no session')
    const r = await send('Runtime.callFunctionOn', {
      objectId: got.session,
      functionDeclaration: `function () {
        const b = this.pane.terminal.buffer.active, n = (y) => /^P(\\d+)#/.exec(b.getLine(y)?.translateToString(true) ?? '')?.[1]
        let a = 0, z = b.length - 1
        while (a < z && !n(a)) a++
        while (z > a && !n(z)) z--
        return JSON.stringify([Math.round(performance.timeOrigin + performance.now()), b.length, +n(a), +n(z)])
      }`,
      returnByValue: true
    })
    if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 300))
    return JSON.parse(r.result.value)
  } finally {
    await c.detach().catch(() => {})
  }
}
/** Every cell of the visible terminal, scrollback included. */
export async function dump(page) {
  const c = await page.context().newCDPSession(page)
  const send = (m, a) => c.send(m, a)
  try {
    const t = await send('Runtime.evaluate', { expression: TRANSPORTS })
    const list = (
      await send('Runtime.getProperties', { objectId: t.result.objectId, ownProperties: true })
    ).result.filter((x) => /^\d+$/.test(x.name))
    if (!list.length) throw new Error('no transport')
    const got = await follow(send, list.at(-1).value.objectId)
    if (!got.session) throw new Error('no session')
    const r = await send('Runtime.callFunctionOn', {
      objectId: got.session,
      functionDeclaration: DUMP,
      returnByValue: true
    })
    if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 300))
    return JSON.parse(r.result.value)
  } finally {
    await c.detach().catch(() => {})
  }
}
