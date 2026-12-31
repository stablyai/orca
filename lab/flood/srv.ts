/* oxlint-disable curly, prefer-template, typescript/no-explicit-any -- throwaway measuring code, kept equal to the locally checked version */
import net from 'node:net'
import { partialRuntimeStore } from '@w/main/runtime/construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '@w/main/runtime/orca-runtime'
import { installMultiplexCleanup } from '@w/main/runtime/rpc/methods/terminal/terminal-multiplex-cleanup'
import { installMultiplexFlowControl } from '@w/main/runtime/rpc/methods/terminal/terminal-multiplex-flow-control'
import { installMultiplexFrameDelivery } from '@w/main/runtime/rpc/methods/terminal/terminal-multiplex-frame-delivery'
import { installMultiplexSlotFrames } from '@w/main/runtime/rpc/methods/terminal/terminal-multiplex-slot-frames'
import { initializeMultiplexStream } from '@w/main/runtime/rpc/methods/terminal/terminal-multiplex-stream-initialization'
import { publishMultiplexInitialSnapshot } from '@w/main/runtime/rpc/methods/terminal/terminal-multiplex-initial-snapshot'
import { loadHeadlessEmulator } from '@w/main/daemon/emulation/headless-emulator-loader'
import { attachTurnBoundedSocketReader } from '@w/main/daemon/transport/framing/daemon-stream-ingest-turn-bound'
const [srcPath, appPath] = process.argv.slice(2, 4)
const DELAY = +process.env.DELAY!
const QUIET = +(process.env.QUIET ?? 0)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
await loadHeadlessEmulator()
const runtime: any = new OrcaRuntimeService(partialRuntimeStore({ getSettings: () => ({}) }))
runtime.parts.ptyHost.setPtyController({
  write: () => true,
  kill: () => true,
  getForegroundProcess: async () => null,
  getSize: () => ({ cols: 100, rows: 24 })
} as any)
runtime.parts.records.resolveLiveLeafForHandle = (h: string) => ({ ptyId: h })
runtime.parts.queries.readTerminal = async () => ({ tail: [] })
const tail: Record<string, { text: string; seq: number }> = {}
const stat = { extra: 0, pictures: 0, fed: 0, images: 0, worst: 0 }
const takeOf = async (id: string, opts: any) => {
  if (id === 'f') {
    stat.pictures++
    if (process.env.TRACE)
      console.error('  srv take rows', opts?.scrollbackRows, 'at', tail[id]!.seq)
  }
  await sleep(DELAY / 2)
  const { text, seq } = tail[id]!
  await sleep(DELAY / 2)
  const rows = 24 + Math.min(5000, opts?.scrollbackRows ?? opts?.maxRows ?? 1000)
  return {
    data: text.split('\r\n').slice(-rows).join('\r\n'),
    cols: 100,
    rows: 24,
    seq,
    source: 'headless',
    pendingEscapeTailAnsi: ''
  }
}
runtime.parts.screens.serializeTerminalBuffer = takeOf
runtime.parts.screens.serializeAuthoritativeTerminalBuffer = takeOf
// Pictures from the server's own copy, which only the extra picture uses.
const ownCopy = runtime.parts.screens.serializeMainTerminalBuffer.bind(runtime.parts.screens)
runtime.parts.screens.serializeMainTerminalBuffer = (id: string, opts: any) => {
  stat.extra++
  return ownCopy(id, opts)
}
const feed = (id: string, d: string) => {
  const t = (tail[id] ??= { text: '', seq: 0 })
  t.text += d
  if (t.text.length > 1.6e6) t.text = Buffer.from(t.text.slice(-8e5), 'latin1').toString('latin1')
  t.seq += d.length
  runtime.parts.ingestion.onPtyData(id, d, Date.now())
}
const ids = ['f', ...Array.from({ length: QUIET }, (_, i) => 'q' + i)]
const app: net.Socket = await new Promise((r) => {
  const s = net.connect(appPath!, () => r(s))
})
app.setNoDelay(true)
// LINK: bytes per second from server to app, 0 for no limit. Frames wait in line, as in a socket's send buffer.
const LINK = +(process.env.LINK ?? 0)
const traffic = { sent: 0, queued: 0, maxQueued: 0 }
const line: Buffer[] = []
let freeAt = 0
const deliverNext = () => {
  const frame = line[0]!
  freeAt += (frame.length / LINK) * 1000
  setTimeout(() => {
    line.shift()
    traffic.queued -= frame.length
    app.write(frame)
    if (line.length > 0) {
      deliverNext()
    }
  }, freeAt - performance.now())
}
const deliver = (frame: Buffer) => {
  traffic.sent += frame.length
  if (LINK === 0) {
    app.write(frame)
    return
  }
  traffic.queued += frame.length
  traffic.maxQueued = Math.max(traffic.maxQueued, traffic.queued)
  line.push(frame)
  if (line.length === 1) {
    freeAt = Math.max(freeAt, performance.now())
    deliverNext()
  }
}
const state: any = {
  runtime,
  streams: new Map(),
  pendingPtyWaitControllers: new Map(),
  registerBinaryStreamHandler: () => () => {},
  ackTotalWindowBytes: 2 << 20,
  ackTotalInFlightBytes: 0,
  ackTotalHoldbackBytes: 0,
  linkEstimate: { enabled: false },
  cursor: 1,
  emit() {},
  sendBinary: (b: Uint8Array) => {
    const h = Buffer.alloc(4)
    h.writeUInt32LE(b.byteLength)
    deliver(Buffer.concat([h, b]))
    return true
  }
}
installMultiplexFrameDelivery(state)
installMultiplexFlowControl(state)
installMultiplexCleanup(state)
installMultiplexSlotFrames(state)
const streams: any[] = []
for (const [i, id] of ids.entries()) {
  feed(id, 'start\r\n')
  const request: any = {
    streamId: i + 1,
    terminal: id,
    client: { id: 'd' + i, type: 'desktop' },
    inputSessionId: 'i' + i,
    capabilities: {
      ackOutput: 1,
      outputPause: 1,
      outputPauseDropNotice: 1,
      inputAck: 1,
      ...(process.env.OLDAPP ? {} : { coveredOutput: 1 })
    }
  }
  const s = await initializeMultiplexStream(state, request, id, () => {})
  streams.push(s)
  await publishMultiplexInitialSnapshot(state, request, s)
}
process.stdout.write('up\n')
let buf = ''
app.on('data', (d) => {
  buf += d.toString('latin1')
  for (let i; (i = buf.indexOf('\n')) >= 0;) {
    const [id, op, b] = JSON.parse(buf.slice(0, i))
    buf = buf.slice(i + 1)
    if (op === -1) {
      finish()
      return
    }
    if (op === -2) {
      const s = streams[id - 1]
      s.ackPendingOutputOverflowed = true
      s.outputBatcher.flush()
      void state.sendAckRecoverySnapshot(s)
      continue
    }
    const s = streams[id - 1]
    void state.handleSlotFrame(s, {
      streamId: id,
      opcode: op,
      seq: 0,
      payload: new Uint8Array(Buffer.from(b, 'base64'))
    })
  }
})
let cpu0 = process.cpuUsage(),
  last = performance.now(),
  n = 0
const tick = () => {
  const t = performance.now()
  stat.worst = Math.max(stat.worst, t - last)
  last = t
  setTimeout(tick, 5)
}
tick()
if (QUIET)
  setInterval(() => {
    n++
    for (let i = 0; i < QUIET; i++) feed('q' + i, `q${n} ${'z'.repeat(60)}\r\n`)
  }, 20)
const src = net.connect(srcPath!)
src.once('connect', () => {
  cpu0 = process.cpuUsage()
  stat.worst = 0
})
const dec = new TextDecoder()
attachTurnBoundedSocketReader(
  src,
  (d: Buffer) => {
    stat.fed += d.length
    feed('f', d.toString('latin1'))
  },
  Buffer.alloc(0)
)
void dec
let cpuEnd: any = null
src.on('end', () => {
  cpuEnd = process.cpuUsage(cpu0)
})
function finish() {
  const c = cpuEnd ?? process.cpuUsage(cpu0)
  process.stdout.write(
    JSON.stringify({
      ...stat,
      ...traffic,
      worst: Math.round(stat.worst),
      cpu: Math.round((c.user + c.system) / 1000),
      rss: Math.round(process.memoryUsage().rss / 1e6)
    }) + '\n'
  )
  setTimeout(() => process.exit(0), 50)
}
