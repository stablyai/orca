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
const COUNTER = `function () {
  const log = (globalThis.__pictures ??= [])
  let n = 0
  for (const o of this) {
    try { if (!Object.hasOwn(o, 'ackTotalInFlightBytes') || !(o.streams instanceof Map) || typeof o.sendFrame !== 'function' || o.__counted) continue } catch { continue }
    o.__counted = true; n++
    const was = o.sendFrame
    o.sendFrame = function (id, opcode, payload) {
      if (opcode === 2) {
        let j = {}
        try { j = JSON.parse(Buffer.from(payload).toString('utf8')) } catch {}
        const s = o.streams.get(id)
        log.push([Date.now(), id, j.reason ?? null, j.requestId ?? null, j.unavailable ?? null, j.seq ?? null, s?.ackRecoveryHistoryOwed ?? null])
      }
      return was.apply(this, arguments)
    }
  }
  return n
}`
const COUNT = REMOTE.replace(
  /  console\.log\(JSON\.stringify\(await look[\s\S]*?\n  process\.exit\(0\)/,
  () => `  if (process.env.READ) {
    console.log((await send('Runtime.evaluate', { expression: 'JSON.stringify(globalThis.__pictures)', returnByValue: true })).result.value)
  } else {
    const r = await send('Runtime.callFunctionOn', { objectId: await all(send, 'Object.prototype'), functionDeclaration: ${JSON.stringify(COUNTER)}, returnByValue: true })
    console.log(JSON.stringify(r.result.value ?? r))
  }
  process.exit(0)`
)
/** Logs every picture the Node server sends to the app; `read` returns the log. */
export function pictures(container, read) {
  return JSON.parse(
    execFileSync(
      'docker',
      [
        'exec',
        '-i',
        '-u',
        'root',
        '-e',
        `READ=${read ? 1 : ''}`,
        container,
        '/opt/labnode/node',
        '-'
      ],
      { input: COUNT, encoding: 'utf8', maxBuffer: 1 << 28, timeout: 60000 }
    )
  )
}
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

// Two counters over the same frames. The first ones read xterm's rows, as in the two judged runs before; `seen` reads
// the layer that the user sees (lab/frames-rule.txt).
const METER = `function () {
  if (this.__metered && globalThis.__meter === this.__metered) return 'measuring'
  const s = this, t = s.pane.terminal, screen = t.element.querySelector('.xterm-screen'), rows = screen.querySelector('.xterm-rows')
  const m = (globalThis.__meter = s.__metered = { on: false })
  m.start = () => Object.assign(m, { on: true, images: 0, pushed: 0, asked: 0, back: 0, blank: 0, gap: 0, gapFed: 0, last: performance.now(), fed: 0, top: 0, seen: false, held: 0, seenBack: 0, seenBlank: 0, seenGap: 0, seenTop: 0, seenText: null, seenAt: 0, max: 0, setback: null, setbacks: [], ready: false, stale: undefined, first: null, losses: [] })
  m.stop = () => { m.on = false; if (m.setback) m.setbacks.push([Math.round(performance.now() - m.setback.at), m.max - m.setback.low, 'open']); if (m.seenText !== m.first) m.ready = true; const losses = m.losses.map((l) => [l.kind, l.picture, l.hold, l.visible, l.more]); const { setbacks, ready, images, pushed, asked, back, blank, gap, gapFed, held, seenBack, seenBlank, seenGap } = m; return { losses, setbacks, ready, images, pushed, asked, back, blank, gap: Math.round(gap), gapFed: Math.round(gapFed), held, seenBack, seenBlank, seenGap: Math.round(seenGap) } }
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
  const read = (text) => {
    const lines = text.split('\\n').map((l) => l.trim()).filter(Boolean)
    const n = lines.findLast((l) => /^\\d+$/.test(l))
    return { empty: !lines.length, n: n && !lines.at(-1).includes('done-') ? +n : null }
  }
  const tick = () => {
    if (m.on && t.element?.querySelector('.xterm-screen .xterm-rows')) {
      // A reconnect can draw the terminal into new elements.
      const screen = t.element.querySelector('.xterm-screen'), rows = screen.querySelector('.xterm-rows')
      const under = rows.innerText, a = read(under)
      if (a.empty) m.blank++
      if (a.n !== null) { m.seen = true; if (a.n < m.top) m.back++; m.top = a.n }
      const hidden = getComputedStyle(screen).opacity === '0'
      if (hidden) m.held++
      const text = hidden ? (t.element.querySelector('[data-terminal-replay-frame] .xterm-rows')?.innerText ?? '') : under
      const b = hidden ? read(text) : a
      if (b.empty) m.seenBlank++
      if (b.n !== null) { if (b.n < m.seenTop) m.seenBack++; m.seenTop = b.n }
      // A setback lasts from the first frame below the highest line already shown until that line is reached again.
      // Until the typed command or a new number shows, the screen still ends with the previous flood's last number. If only the
      // end of the new flood is ever shown, there was no setback.
      if (m.stale === undefined) { m.stale = b.n; m.first = text }
      if (b.n === null || b.n !== m.stale) m.ready = true
      if (b.n === null || !m.ready) {}
      else if (b.n < m.max) { m.setback ??= { at: performance.now(), low: b.n }; m.setback.low = Math.min(m.setback.low, b.n) }
      else { if (m.setback) m.setbacks.push([Math.round(performance.now() - m.setback.at), m.max - m.setback.low]); m.setback = null; m.max = b.n }
      for (const l of m.losses) if (l.visible === null && (b.n > l.number || text.includes('-42'))) l.visible = Math.round(performance.now() - l.t)
      if (text !== m.seenText) {
        const now = performance.now()
        if (m.seenTop && m.seenAt) m.seenGap = Math.max(m.seenGap, now - m.seenAt)
        m.seenText = text; m.seenAt = now
      }
    }
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
  // Every row the terminal still holds above the end marker must be the next number.
  m.lines = (id) => {
    const b = t.buffer.active, rows = []
    for (let i = 0; i < b.length; i++) rows.push(b.getLine(i).translateToString(true))
    const end = rows.lastIndexOf('done-' + id + '-42'), r = { rows: end, repeats: 0, missing: 0, changed: 0, first: [] }
    const odd = (k, i) => { r[k]++; if (r.first.length < 6) r.first.push([k, i, rows.slice(Math.max(0, i - 2), i + 3)]) }
    if (end < 0) return { ...r, rows: -1, changed: 1 }
    if (rows[end - 1] !== '1000000') odd(Number(rows[end - 1]) < 1000000 ? 'missing' : 'changed', end)
    let top = end - 1
    for (let i = end - 1; i > 0; i--) {
      if (/-42$|^\\S+:.*\\$ /.test(rows[i - 1]) || rows[i] === '1') break
      if (rows[i] === '995501' || rows[i] === '997001') { if (/^\\d+$/.test(rows[i - 1]) && +rows[i - 1] > +rows[i]) odd('repeats', i); if (!/^\\d+$/.test(rows[i - 1])) break }
      const a = rows[i - 1], c = rows[i]; top = i - 1
      if (!/^\\d+$/.test(a)) odd('changed', i - 1)
      else if (/^\\d+$/.test(c) && +c !== +a + 1) odd(+c <= +a ? 'repeats' : 'missing', i)
    }
    // After the marker only the prompt: a second copy of the end is a repeat too.
    const after = rows.slice(end + 1).filter(Boolean)
    if (after.length > 1) odd(after.some((x) => /^\\d+$/.test(x) || x.includes('done-')) ? 'repeats' : 'changed', end + 1)
    const same = rows.filter((x) => x === 'done-' + id + '-42').length
    if (same > 1) odd('repeats', end)
    return { ...r, top, after }
  }
  // Positions of all that reaches the pane, in the order it gets it. Output held back during a repaint comes a second time from finish().
  const w = (m.at = { blocks: 0, pictures: 0, across: 0, shown: 0, gaps: 0, near: 0, nearRepeats: 0, nearMissing: 0, nearEvicted: 0, evictions: 0, statusEvicted: 0, attributesEvicted: 0, status: 0, attributes: 0, statusOut: 0, attributesOut: 0, statusCovered: 0, attributesCovered: 0, statusGiven: 0, attributesGiven: 0, statusMade: 0, attributesMade: 0, nearBehind: 0, acrossDrawn: 0, acrossCovered: 0, acrossEvicted: 0, log: [] })
  // Right after a picture the first new output is given to the terminal in two parts, and between them its rows are read:
  // in a flood they are gone from the history a moment later.
  // evicted: the app itself threw away output that it held over its limit of 512 KB, so numbers are missing there whatever the server sent.
  // behind: the app drew output that it had held since before a newer picture, which shows it already. The server sent it once and in order.
  let after = 0, evicted = false, behind = false, fresh = false
  const joint = () => {
    const b = t.buffer.active, end = b.baseY + b.cursorY, rows = []
    for (let i = Math.max(0, end - 260); i < end; i++) rows.push(b.getLine(i).translateToString(true))
    w.near++
    // A joint inside a number spoils one row, so the row after it tells a repeat from a gap.
    const n = (i) => (/^\\d+$/.test(rows[i] ?? '') ? +rows[i] : null)
    for (let i = 1; i < rows.length; i++) {
      if (n(i - 1) === null || n(i) === null || n(i) === n(i - 1) + 1) continue
      const k = evicted ? 'nearEvicted' : behind ? 'nearBehind' : (n(i + 1) ?? n(i) + 1) <= n(i - 1) + 1 ? 'nearRepeats' : 'nearMissing'
      w[k]++; note(k, rows.slice(Math.max(0, i - 2), i + 3))
      return
    }
  }
  const write = t.write
  // Where the app loses an answer: output given to the terminal, answers that the terminal makes, answers that leave the app.
  const answers = (d, to) => {
    const a = d.split('\\x1b[0n').length - 1, b = (d.match(/\\x1b\\[\\?[\\d;]*c/g) ?? []).length
    w['status' + to] += a; w['attributes' + to] += b
    if (a + b) note('answer ' + to, a, b)
  }
  t.onData((d) => answers(d, 'Made'))
  t.write = function (d, done) {
    if (typeof d === 'string') {
      const a = d.split('\\x1b[5n').length - 1, b = d.split('\\x1b[c').length - 1
      w.statusGiven += a; w.attributesGiven += b
      if (a + b) note('query given to the terminal', a, b)
    }
    if (typeof d === 'string') for (const c of waiting) if (at - c.seq < 3e6 && d.includes(c.mark)) { w.acrossDrawn++; note('acrossDrawn', c.seq); waiting.splice(waiting.indexOf(c), 1); break }
    if (!after || typeof d !== 'string' || !/\\d\\r?\\n\\d/.test(d)) return write.apply(this, arguments)
    after--
    write.call(this, d.slice(0, 1200), joint)
    return write.call(this, d.slice(1200) || new Uint8Array(0), done)
  }
  // Every answer of the app goes through here, whether its terminal or its own code made it.
  const send = s.transport.sendInputImmediate
  s.transport.sendInputImmediate = function (d, ...a) { answers(d, 'Out'); return send.call(this, d, ...a) }
  // A query can be split between two blocks, or between a picture and the block after it.
  let tail = null
  const asks = (d, to, next) => {
    const joined = next && !to && tail !== null ? tail + d : d
    const cut = next && !to && tail === null
    w['status' + to] += joined.split('\\x1b[5n').length - 1 + (cut && /^(\\[5|5)?n/.test(d))
    w['attributes' + to] += joined.split('\\x1b[c').length - 1 + (cut && /^\\[?c/.test(d))
    if (/\\x1b\\[(5n|c)/.test(joined)) note('query arrived' + (to && ', then ' + to), joined.split('\\x1b[5n').length - 1, joined.split('\\x1b[c').length - 1)
    if (!to) tail = d.match(/\\x1b(\\[5?)?$/)?.[0] ?? ''
  }
  let at = null, pic = -1, again = false
  const note = (...a) => { w.log.push([Math.round(performance.now()), ...a]); if (w.log.length > 3000) w.log.splice(0, 1000) }
  const over = (o, k, f) => { const was = o[k]; o[k] = function (...a) { f(...a); return was.apply(this, a) } }
  const hold = s.reattachDeferral, finish = hold.finish
  let held = [], drawn = null, asked = -1, open = [], crossed = []
  const waiting = []
  hold.finish = function (...a) {
    const was = again; again = true; drawn = new Set()
    if (held.length) { after = 3; fresh = false; behind = false }
    try { return finish.apply(this, a) } finally {
      again = was
      if (!hold.active) {
        const lost = drawn.size ? held.filter((b) => !drawn.has(b[1])) : []
        evicted = lost.length > 0
        // Only output that is really drawn can show a repeat; the rest was thrown away or was already in a newer picture.
        for (const c of crossed) { const k = c.covered ? 'acrossCovered' : drawn.has(c.seq) ? 'waits to be drawn' : 'acrossEvicted'; if (k in w) { w[k]++; note(k, c.seq); if (waiting.includes(c)) waiting.splice(waiting.indexOf(c), 1) } }
        crossed = []
        if (evicted) { w.evictions++; note('evicted', lost.reduce((n, b) => n + b[1] - b[0], 0), lost[0][0], lost.at(-1)[1]); for (const b of lost) asks(b[2], 'Evicted', false) }
        held = []
      }
    }
  }
  // A loss: what reaches the pane jumps ahead, by a pushed picture that shows more than was sent or by output that starts too late.
  // Its clock starts at the last output before it; the next output ends the hold.
  let last = null
  const lose = (kind) => {
    if (!m.on || !last) return
    const open = m.losses.find((l) => l.hold === null)
    if (open) open.more++
    else m.losses.push({ kind, t: last[0], number: last[1], picture: null, hold: null, visible: null, more: 0 })
  }
  const since = (k) => { for (const l of m.losses ?? []) if (l.hold === null && l[k] === null) l[k] = Math.round(performance.now() - l.t) }
  over(s, 'replayDataCallback', (d, x) => { if (at !== null && x?.snapshotSeq > at) lose('picture'); since('picture'); w.pictures++; note('picture', x?.snapshotSeq ?? null, d.length); tail = null; fresh = true; if (typeof x?.snapshotSeq === 'number') at = pic = x.snapshotSeq })
  // The server goes on after a picture that the app asked for; the app can draw it later than the next output comes.
  over(s, 'applyMainBufferSnapshot', (x) => {
    note('asked picture', x?.seq ?? null); if (!(x?.seq > asked)) return
    asked = x.seq; const was = open.length; for (const from of open) if (from <= asked) note('gap covered', from); open = open.filter((from) => from > asked); w.gaps -= was - open.length
  })
  over(s, 'dataCallback', (d, x) => {
    if (again) { drawn?.add(x?.seq); if (x?.seq <= pic && !(x.coveredThroughSeq >= x.seq) && held.some((b) => b[1] === x.seq && b[3] < w.pictures)) behind = true; for (const c of crossed) if (c.seq === x?.seq && x.coveredThroughSeq >= c.at) c.covered = true; note('held, now drawn', x?.seq ?? null, x?.coveredThroughSeq ?? null); if (x?.seq <= x?.coveredThroughSeq) asks(d, 'Covered', false); return }
    asks(d, '', typeof x?.seq === 'number' && x.seq - (x.rawLength ?? d.length) === at)
    w.blocks++
    if (typeof x?.seq !== 'number') { note('no position', d.length, d.slice(0, 20)); return }
    const from = x.seq - (x.rawLength ?? d.length)
    const kind = at === null || from === at || (from > at && from <= asked) ? '' : from > at ? 'gaps' : x.seq > at ? 'across' : 'shown'
    if (kind) w[kind]++
    if (kind === 'gaps') { open.push(from); lose('gap') }
    if (kind !== 'shown') { since('hold'); last = [performance.now(), +(d.slice(-40).match(/\\d+(?=\\r?\\n)/g)?.at(-1) ?? last?.[1] ?? 0)] }
    if (kind === 'across') { const c = { seq: x.seq, at, mark: d.slice(Math.max(0, at - from - 40), at - from + 40) }; waiting.push(c); if (waiting.length > 8) waiting.shift(); if (hold.active) crossed.push(c) }
    if (hold.active) held.push([from, x.seq, d, w.pictures])
    else if (fresh) { fresh = false; evicted = false; behind = false; after = 3 }
    note(kind || 'output', from, x.seq)
    if (kind !== 'shown') at = x.seq
  })
  // Every query of the four kinds that reaches the pane, once per arrival: with a position in the stream, or handed back by the server without one.
  const Q = (m.asks4 = { got: { status: 0, attributes: 0, cursor: 0, mode: 0, unclear: 0 }, back: { status: 0, attributes: 0, cursor: 0, mode: 0, unclear: 0 } })
  const KIND4 = { '5n': 'status', 'c': 'attributes', '6n': 'cursor', '?2004$p': 'mode' }
  let open4 = '', cut4 = false
  // A flood starts with the echo of the typed command, whose first letter is no rest of a query.
  m.asks4Start = () => { open4 = ''; cut4 = false }
  over(s, 'replayDataCallback', (d) => { open4 = d.match(/\\x1b(?:\\[[?\\d$]*)?$/)?.[0] ?? ''; cut4 = open4 === '' })
  over(s, 'dataCallback', (d, x) => {
    if (again) return
    const to = typeof x?.seq === 'number' ? Q.got : Q.back
    // A picture can end inside a query without saying so; then the next block starts with its last characters.
    if (cut4) { const h = /^(?:\\[?(5n|6n|c)|\\[?\\??\\d*\\$?(p)|(n))/.exec(d); if (h) { const k = h[1] ? KIND4[h[1]] : h[2] ? 'mode' : 'unclear'; to[k]++; note('query4', k, x?.seq ?? null) } }
    cut4 = false
    const all = open4 + d
    for (const h of all.matchAll(/\\x1b\\[(5n|6n|c|\\?2004\\$p)/g)) { to[KIND4[h[1]]]++; note('query4', KIND4[h[1]], x?.seq ?? null) }
    open4 = all.match(/\\x1b(?:\\[[?\\d$]*)?$/)?.[0] ?? ''
  })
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
    const r = await send('Runtime.callFunctionOn', { objectId: got.session, functionDeclaration: METER })
    if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 400))
    return r.result.value
  } finally {
    await c.detach().catch(() => {})
  }
}
