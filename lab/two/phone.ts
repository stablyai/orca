/* A phone without a screen, throwaway lab code: the phone's own credit, resume and layout code over one real paired socket, drawn into the headless terminal library. */
import { Terminal } from '@xterm/headless'
import { MOBILE_RUNTIME_CLIENT_CAPABILITIES } from 'REPO/mobile/src/transport/connection/mobile-runtime-client-capabilities'
import { createTerminalOutputAck } from 'REPO/mobile/src/terminal/output-flow/terminal-output-ack'
import { TerminalResumeState, createTerminalStreamResumeCursor } from 'REPO/mobile/src/terminal/session/streaming/terminal-stream-resume'
import { acceptTerminalLayoutSeq } from 'REPO/mobile/src/terminal/session/streaming/terminal-stream-layout'
import { pairedRuntimeConnectionFromOffer } from 'REPO/src/shared/remote-runtime/pairing/paired-runtime-connection'
import { decodePairingOffer } from 'REPO/src/shared/remote-runtime/pairing/pairing'
import { openRemoteRuntimePassthroughSocket } from 'REPO/src/shared/remote-runtime/remote-runtime-passthrough-socket'
import { decodeTerminalStreamFrame, decodeTerminalStreamJson, decodeTerminalStreamText, TerminalStreamOpcode as Op } from 'REPO/src/shared/terminal/stream/terminal-stream-protocol'

type Any = Record<string, any>
const now = () => Math.round(performance.now())
const decoder = new TextDecoder('utf-8', { ignoreBOM: true })
let pairing: Any, host: string, handle: string, socket: Any = null, term: Terminal, size = { cols: 48, rows: 40 }
let nextId = 0
const waits = new Map<string, (r: Any) => void>()
const snaps = new Map<number, { meta: Any; chunks: string[] }>()
const resumeState = new TerminalResumeState()
const marks = new Map<string, number>()
let ack: Any, resume: Any, subId = '', gone = false, initialized = false, snapStream: unknown, streamId: unknown
// While `still` is set the page parses nothing, as a phone whose page is busy.
let still = false
let page: { data: string; settle: (() => void) | null; joint: boolean; after?: string }[] = []
let pageBusy = false
const c: Any = {}
const reset = () => Object.assign(c, { on: true, snapshots: 0, scrollbacks: 0, resized: 0, resumed: 0, data: 0, units: 0, pause: 0, last: 0, near: 0, nearRepeats: 0, nearMissing: 0, textRepeats: 0, textMissing: 0, textChanged: 0, log: [], bad: [], ended: 0, firstBehind: 0, recoveries: 0, blocksWithPosition: 0, blocksWithout: 0, faultsAfter: [] })
reset()
const note = (...a: unknown[]) => { c.log.push([now(), ...a]); if (c.log.length > 4000) c.log.splice(0, 1000) }
const rowsOf = () => { const b = term.buffer.active, r: string[] = []; for (let i = 0; i < b.length; i++) r.push(b.getLine(i)!.translateToString(true)); return r }

// All text between two pictures, number by number.
let part = '', prev: number | null = null, whole = false
const cut = () => { part = ''; prev = null; whole = false }
const text = (d: string) => {
  const l = (part + d).split('\n'); part = l.pop()!
  for (const raw of l) {
    const t = raw.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '').replace(/\r/g, '')
    if (!whole) { whole = true; prev = null; continue }
    if (!/^\d+$/.test(t)) { if (prev !== null && prev !== 1000000) { c.textChanged++; c.faultsAfter.push(pic.kind); c.bad.push(['text changed', prev, t.slice(0, 80)]) } prev = null; continue }
    if (prev !== null && +t !== prev + 1 && !(prev === 1000000)) { c[+t <= prev ? 'textRepeats' : 'textMissing']++; c.faultsAfter.push(pic.kind); c.bad.push(['text', prev, +t]) }
    prev = +t
  }
}
let jointAfter = 'none'
const joint = () => {
  const b = term.buffer.active, end = b.baseY + b.cursorY, r: string[] = []
  for (let i = Math.max(0, end - 300); i < end; i++) r.push(b.getLine(i)!.translateToString(true))
  c.near++; const after = jointAfter
  const n = (i: number) => (/^\d+$/.test(r[i] ?? '') ? +r[i] : null)
  for (let i = 1; i < r.length; i++) {
    if (n(i - 1) === null || n(i) === null || n(i) === n(i - 1)! + 1 || n(i) === 1) continue
    c[n(i)! <= n(i - 1)! ? 'nearRepeats' : 'nearMissing']++; c.bad.push(['joint', r.slice(Math.max(0, i - 2), i + 3), after]); c.faultsAfter.push(after); return
  }
}
let joints = 0
// The last picture, with its position if the server gives one (a recovery picture has none), and the end of the last block.
let pic: Any = { kind: 'none', seq: null }, blocks = 0
const place = (seq: number, length: number) => {
  // Text without a position, such as a repeated query, carries the stream's own small counter.
  if (!(seq > 1e6)) { c.blocksWithout++; return }
  c.blocksWithPosition++
  const from = seq - length
  if (pic.kind === 'first' && typeof pic.seq === 'number' && from < pic.seq) { c.firstBehind++; note('behind the first picture', from, seq, pic.seq) }
  if (blocks++ < 6) note('block', from, seq)
}
function pump() {
  if (still || pageBusy || !page.length) return
  const w = page.shift()!
  pageBusy = true
  const t = term
  t.write(w.data, () => { pageBusy = false; if (t === term && w.joint) { jointAfter = w.after ?? 'none'; joint() } w.settle?.(); pump() })
}
const init = (cols: number, rows: number, data: string) => {
  // The page starts over with the picture; what it had not parsed is settled and thrown away.
  for (const w of page) w.settle?.()
  page = []; pageBusy = false
  term = new Terminal({ cols, rows, scrollback: 5000, allowProposedApi: true })
  page.push({ data, settle: null, joint: false }); joints = 3; cut(); pump()
}
const web = {
  writeWithParseAck: (data: string, settle: () => void) => { page.push({ data, settle, joint: joints > 0, after: pic.kind }); if (joints > 0) joints--; pump() },
  write: (data: string) => { page.push({ data, settle: null, joint: joints > 0, after: pic.kind }); if (joints > 0) joints--; pump() }
}
function request(method: string, params: unknown, ms = 15000): Promise<Any> {
  const id = `p${++nextId}`
  return new Promise((ok, no) => {
    const t = setTimeout(() => { waits.delete(id); no(new Error(`${method}: no reply`)) }, ms)
    waits.set(id, (r) => { clearTimeout(t); waits.delete(id); r.ok ? ok(r) : no(new Error(`${method}: ${r.error?.code} ${r.error?.message}`)) })
    if (!socket) return no(new Error('not connected'))
    socket.send(JSON.stringify({ id, deviceToken: pairing.deviceToken, method, params, executionHost: host }))
  })
}
function event(d: Any) {
  if (d.type === 'end' || d.type === 'error') { note(d.type, d.message ?? null); resume.ended(d.type); c.ended++; gone = true; return }
  if (d.type === 'subscribed') {
    acceptTerminalLayoutSeq(marks, handle, d); ack.start(d); streamId = d.streamId
    note('subscribed', d.streamId, Boolean(d.outputAck), Boolean(d.resumed))
    if (resume.subscribed(d)) { pic = { kind: 'resumed', seq: null }; blocks = 0; c.resumed++; initialized = true; snapStream = d.streamId }
    return
  }
  if (!acceptTerminalLayoutSeq(marks, handle, d)) return
  if (d.type === 'scrollback') {
    if (d.streamId === snapStream && initialized) return
    c.scrollbacks++; pic = { kind: 'first', seq: d.seq ?? null }; blocks = 0; note('scrollback', d.seq ?? null, d.serialized?.length)
    init(d.cols ?? size.cols, d.rows ?? size.rows, d.serialized ?? ''); initialized = true; snapStream = d.streamId; resume.snapshotApplied(d.streamId)
  } else if (d.type === 'data') {
    const t = now(); place(d.outputSeq ?? 0, d.chunk.length)
    if (c.last && c.data > 1) c.pause = Math.max(c.pause, t - c.last)
    c.last = t; c.data++; c.units += d.chunk.length
    text(d.chunk); resume.output(d, true)
    const settle = ack.owe(d)
    settle ? web.writeWithParseAck(d.chunk, settle) : web.write(d.chunk)
  } else if (d.type === 'resized') {
    note('resized', d.reason ?? null, d.cols, d.rows, d.serialized?.length ?? null)
    if (typeof d.serialized === 'string') { pic = { kind: /output-credit-overflow/.test(d.reason ?? '') ? 'recovery' : 'other', seq: null }; blocks = 0; if (pic.kind === 'recovery') c.recoveries++; if (/overflow/.test(d.reason ?? '')) c.snapshots++; else c.resized++; resume.invalidate(); init(d.cols, d.rows, d.serialized) }
    else term.resize(d.cols, d.rows)
  }
}
const ops: Record<string, (...a: any[]) => any> = {
  async pair(offer: string, executionHost: string) { pairing = decodePairingOffer(offer); host = executionHost; if (pairing.scope !== 'mobile') throw new Error(`scope ${pairing.scope}`); await ops.open(); return pairing.scope },
  async open() {
    socket = await openRemoteRuntimePassthroughSocket(pairedRuntimeConnectionFromOffer(pairing as never), MOBILE_RUNTIME_CLIENT_CAPABILITIES, {
      onText: (t: string) => {
        const m = JSON.parse(t)
        if (m.id === subId) { if (!m.ok) { note('refused', m.error?.code, m.error?.message); gone = true } else event(m.result ?? {}); return }
        waits.get(m.id)?.(m)
      },
      onBinary: (b: Uint8Array) => {
        const f = decodeTerminalStreamFrame(b as never)
        if (!f) { note('unreadable'); c.textChanged++; return }
        const id = f.streamId
        if (f.opcode === Op.Output) event({ type: 'data', streamId: id, chunk: decoder.decode(f.payload), outputSeq: f.seq })
        else if (f.opcode === Op.SnapshotStart) snaps.set(id, { meta: decodeTerminalStreamJson(f.payload) as Any, chunks: [] })
        else if (f.opcode === Op.SnapshotChunk) snaps.get(id)?.chunks.push(decodeTerminalStreamText(f.payload))
        else if (f.opcode === Op.SnapshotEnd) { const s = snaps.get(id); if (s) { snaps.delete(id); event({ ...s.meta, type: s.meta.kind === 'resized' ? 'resized' : 'scrollback', streamId: id, serialized: s.chunks.join('') }) } }
        else if (f.opcode === Op.Resized) event({ ...(decodeTerminalStreamJson(f.payload) as Any), type: 'resized', streamId: id })
        else note('frame', f.opcode)
      },
      onClose: (e: Error) => { note('socket closed', e.message); socket = null; gone = true }
    } as never, { timeoutMs: 15000 } as never)
  },
  async list() { return (await request('terminal.list', {})).result.terminals },
  async subscribe(h?: string) {
    if (h) handle = h
    gone = false
    ack = createTerminalOutputAck({ client: { sendRequest: (m: string, p: unknown) => request(m, p) } as never, capabilities: { terminalBinaryStream: 1 }, terminal: web as never, isCurrent: () => !gone })
    resume = createTerminalStreamResumeCursor(resumeState, handle, true)
    const before = c.scrollbacks + c.resumed
    subId = `s${++nextId}`
    socket.send(JSON.stringify({ id: subId, deviceToken: pairing.deviceToken, method: 'terminal.subscribe', params: { terminal: handle, client: { id: pairing.deviceToken, type: 'mobile' }, viewport: size, intent: 'user', capabilities: ack.capabilities, ...resume.params }, executionHost: host }))
    for (let i = 0; i < 300 && c.scrollbacks + c.resumed === before; i++) { if (gone) throw new Error('refused: ' + JSON.stringify(c.log.slice(-2))); await new Promise((r) => setTimeout(r, 50)) }
    if (c.scrollbacks + c.resumed === before) throw new Error('no first picture')
    return { resumed: c.resumed, cols: term.cols, rows: term.rows, asked: Object.keys(resume.params) }
  },
  start() { reset(); return true },
  pos() { const { log, on, last, ...r } = c; return { ...r, live: !gone } },
  log() { return c.log },
  stand(on: boolean) { still = on; if (!on) pump(); return true },
  async size(cols: number, rows: number) {
    size = { cols, rows }
    const r = (await request('terminal.updateViewport', { terminal: handle, client: { id: pairing.deviceToken, type: 'mobile' }, viewport: size })).result
    if (r?.applied ?? r?.updateViewport?.applied) term.resize(cols, rows)
    return r
  },
  close() { resume.stop(initialized); socket?.close(); socket = null; gone = true; return true },
  async type(t: string) { return (await request('terminal.send', { terminal: handle, text: t, enter: true, client: { id: pairing.deviceToken, type: 'mobile' } })).result },
  rows() { return rowsOf() },
  has(t: string) { return !still && !pageBusy && page.length === 0 && rowsOf().includes(t) }
}
process.on('message', async (m: Any) => {
  try { process.send!({ id: m.id, result: (await ops[m.op]!(...m.args)) ?? null }) } catch (e) { process.send!({ id: m.id, error: String((e as Error).stack ?? e).slice(0, 600) }) }
})
process.send!({ ready: true })
