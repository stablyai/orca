/* oxlint-disable curly, max-lines, no-unused-vars, prefer-template, typescript/no-explicit-any -- throwaway measuring code, kept equal to the locally checked version */
import {
  bindDesktopCapabilityReplyGate,
  installPaneCapabilityReplies
} from '@/components/terminal-pane/pty-connection/emulation/pane-capability-replies'
import { extractCompleteRendererQueryData } from '#shared/terminal/protocol/queries/terminal-reply-query-extraction'
import { appendFileSync } from 'node:fs'
import { Terminal } from '@xterm/xterm'
import * as replayGuard from '@/lib/pane-manager/terminal-replay/replay-guard'
const vi: any = {
  stubGlobal: (k: string, v: any) => {
    ;(globalThis as any)[k] = Object.assign((globalThis as any)[k] ?? {}, v)
  }
}
import { PANE_TERMINAL_WINDOW_OPTIONS } from '@/lib/pane-manager/pane-terminal-options'
import { TerminalStreamPosition } from '@/components/terminal-pane/pty-transport/delivery/terminal-stream-position'
import { bindForegroundOutputRefresh } from '@/components/terminal-pane/pty-connection/output/foreground-output-refresh'
import { bindLiveDataCallback } from '@/components/terminal-pane/pty-connection/output/live-data-callback'
import { bindWritePtyOutputToXterm } from '@/components/terminal-pane/pty-connection/output/write-pty-output-to-xterm'
import { RendererOrderedSequence } from '@/components/terminal-pane/pty-connection/output/renderer-ordered-sequence'
import { ReattachLiveDataDeferral } from '@/components/terminal-pane/pty-connection/output/reattach-live-data-deferral'
import { bindDeferredColdRestoreAndSnapshot } from '@/components/terminal-pane/pty-connection/deferred-cold-restore-and-snapshot'
import { bindHiddenOutputFloodRepaint } from '@/components/terminal-pane/pty-connection/output-restore/hidden-output-flood-repaint'
import { bindAbandonHiddenOutputRestore } from '@/components/terminal-pane/pty-connection/output-restore/hidden-output-restore-abandon'
import { bindHiddenOutputRestoreChunk } from '@/components/terminal-pane/pty-connection/output-restore/hidden-output-restore-chunk'
import { bindHiddenOutputRestoreDrain } from '@/components/terminal-pane/pty-connection/output-restore/hidden-output-restore-drain'
import { bindHiddenOutputRestoreRequest } from '@/components/terminal-pane/pty-connection/output-restore/hidden-output-restore-request'
import {
  bindHiddenOutputRestoreDemand,
  bindHiddenOutputRestoreReset,
  initializeHiddenOutputRestoreState
} from '@/components/terminal-pane/pty-connection/output-restore/hidden-output-restore-state'
import { bindHiddenOutputRestoreSnapshot } from '@/components/terminal-pane/pty-connection/output-restore/hidden-output-restore-snapshot'
import { bindSerializeHiddenOutputSnapshot } from '@/components/terminal-pane/pty-connection/output-restore/hidden-output-snapshot-serialize'
import { createTerminalStructuralReplayCoordinator } from '@/lib/pane-manager/terminal-replay/terminal-structural-replay-coordinator'
import { markTerminalPinnedViewport } from '@/lib/pane-manager/terminal-scroll/terminal-scroll-intent'
import { TerminalIdleCursorReset } from '@/components/terminal-pane/emulation/terminal-idle-cursor-reset'

import {
  bindHiddenRendererQueryAdmission,
  bindHiddenStartupRendererQueryWrite
} from '@/components/terminal-pane/pty-connection/output/hidden-startup-renderer-query-write'
import {
  TerminalStreamOpcode,
  decodeTerminalStreamFrame,
  decodeTerminalStreamText,
  encodeTerminalStreamJson
} from '#shared/terminal/stream/terminal-stream-protocol'
import { RemoteRuntimeTerminalMultiplexer } from '@/runtime/hosted-terminals/streams/transport/remote-runtime-terminal-multiplexer'
import { createPtyOutputProcessor } from '@/components/terminal-pane/pty-transport/output/pty-output-processor'
import { snapshotReplayOptions } from '@/components/terminal-pane/pty-transport/remote-runtime/output/snapshot-replay-options'
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
function pane(local = false) {
  const terminal = new Terminal({
    cols: 100,
    rows: 24,
    scrollback: 5000,
    allowProposedApi: true,
    windowOptions: PANE_TERMINAL_WINDOW_OPTIONS
  })
  const id = local ? 'local-pty' : 'remote:host@@terminal'
  const live = { id: id as string | null }
  const asks: ((v: any) => void)[] = []
  const transport: any = {
    getPtyId: () => live.id,
    sendInput: () => true,
    sendInputImmediate: () => true,
    serializeBuffer: () => null,
    serializeBufferOutcome: () => new Promise((r) => asks.push(r))
  }
  vi.stubGlobal('window', { api: { pty: {} }, setTimeout, clearTimeout })
  const session: any = {
    pane: { id: 1, leafId: 'leaf', terminal },
    disposed: false,
    manager: { hasWebglRenderer: () => true },
    transport,
    deps: {
      isVisibleRef: { current: true },
      isActiveRef: { current: true },
      tabId: 'tab',
      worktreeId: 'w',
      paneTransportsRef: { current: new Map([[1, transport]]) },
      replayingPanesRef: { current: new Map() }
    },
    streamPosition: new TerminalStreamPosition(),
    transportStreamGeneration: 1,
    pendingHiddenSnapshotFit: null,
    pendingReattachFit: null,
    hiddenStartupRendererQueryPending: '',
    hiddenRendererStateDirty: false,
    canUseMainBufferSnapshot: () => local,
    canUseHiddenOutputSnapshot: () => true,
    idleCursorReset: new TerminalIdleCursorReset(),
    paneStartup: null,
    replayWriteQueue: Promise.resolve(),
    skippedQueryCarry: null,
    kittyKeyboardModes: { isAlternateScreen: false, snapshotFlags: 0, scan: () => {} },
    inputEchoDelay: { samples: [], pendingInputAt: null },
    gridDriftProbe: { schedule: () => {} },
    lastTerminalInputAt: -1e9,
    startupTiming: null,
    predictiveEcho: null,
    mainSideEffectAuthority: true,
    agentCompletionCoordinator: { observeOutputActivity() {} },
    revokeHiddenGraphicsAfterGap: () => true,
    synchronizedForegroundOutputActive: false,
    synchronizedForegroundMarkerTail: '',
    shouldProtectNativeWindowsSynchronizedOutput: false
  }
  initializeHiddenOutputRestoreState(session)
  session.structuralReplayCoordinator = createTerminalStructuralReplayCoordinator(terminal as any)
  session.reattachDeferral = new ReattachLiveDataDeferral(session)
  session.rendererSequence = new RendererOrderedSequence(session)
  for (const bind of [
    bindForegroundOutputRefresh,
    bindHiddenOutputFloodRepaint,
    bindHiddenOutputRestoreDemand,
    bindHiddenOutputRestoreChunk,
    bindHiddenOutputRestoreDrain,
    bindAbandonHiddenOutputRestore,
    bindSerializeHiddenOutputSnapshot,
    bindHiddenOutputRestoreRequest,
    bindHiddenOutputRestoreReset,
    bindDeferredColdRestoreAndSnapshot,
    bindHiddenOutputRestoreSnapshot,
    bindLiveDataCallback,
    bindWritePtyOutputToXterm,
    bindHiddenStartupRendererQueryWrite
  ])
    (bind as any)(session)
  const quiet = () => {}
  Object.assign(session, {
    isPaneOnAlternateScreen: () => false,
    rememberReattachPayloadAgentSignal: quiet,
    applySnapshotKittyKeyboardModes: quiet,
    hasLiveAgentReattachStatusOrTitleSignal: () => false,
    shouldPreserveAgentReattachModes: () => false,
    observeStartupDraftPasteReadiness: quiet,
    observeLiveMode2031Chunk: quiet,

    schedulePendingStartupCommandDelivery: quiet,
    sendFocusedReattachFocusInAfterReplay: quiet,
    resetHiddenOutputRestoreIfPtyChanged: quiet,
    shouldAnswerPaneOscColorQueries: () => true,
    remoteOutputGatedPtyId: null,
    runtimeEnvironmentId: null,
    isNativeWindowsConpty: false,
    shouldSnapshotHiddenCodexOutput: feat.codex === true,
    isLatencySensitiveForegroundOutput: () => false,
    syncHiddenRendererPtyDelivery: quiet,
    registerSideEffectFactConsumerForPty: quiet,
    dropSideEffectFactConsumer: quiet,
    scheduleReattachIdleAgentCursorReset: quiet,
    requestRemoteProgramRedraw: quiet,
    beforeTerminalOutputWrite: quiet,
    createReattachGridPush: () => ({ continuation: quiet, shouldContinue: () => true })
  })
  Object.defineProperty(terminal, 'element', {
    value: {
      querySelector: () => ({ getBoundingClientRect: () => ({ width: 2000, height: 480 }) })
    }
  })
  terminal.options.theme = { background: '#101010', foreground: '#efefef' }
  ;(bindHiddenRendererQueryAdmission as any)(session)
  ;(bindDesktopCapabilityReplyGate as any)(session)
  ;(installPaneCapabilityReplies as any)(session)
  return { session, terminal, asks, live }
}
const feat: any = {}
import net from 'node:net'
const [srcless, appPath] = [0, process.argv[2]!]
void srcless
const SECS = +(process.env.SECS ?? 8),
  HIDE = process.env.SCEN === 'reveal'
const g: any = replayGuard
type Row = {
  asks: number
  answers: number
  pushed: number
  live: number
  maxStale: number
  gapSamples: number
  samples: number
  firstShown: number | null
  lag: number
}
const views: any[] = []
function view(streamId: number, name: string, sock: () => net.Socket) {
  const { session, terminal } = pane(!!process.env.LOCAL)
  terminal.resize(100, 24)
  const r: any = {
    asks: 0,
    resyncs: 0,
    answers: 0,
    pushed: 0,
    live: 0,
    maxStale: 0,
    staleAt: 0,
    gapSamples: 0,
    samples: 0,
    recovery: [] as number[]
  }
  let lastPaint = performance.now()
  r.on = false
  const real0 = terminal.write.bind(terminal)
  let busy = 0
  const V = +(process.env.VIEW ?? 0) * 1000
  const xw = (d: any, c: any) =>
    real0(d, () => {
      if (!V) return c()
      const now = performance.now()
      busy = Math.max(busy, now) + d.length / V
      if (busy - now < 1) c()
      else setTimeout(c, busy - now)
    })
  ;(terminal as any).write = (d: any, c: any) =>
    xw(d, () => {
      if (d.length > 0) {
        const t = performance.now()
        if (r.on && t - lastPaint > r.maxStale) {
          r.maxStale = t - lastPaint
          r.staleAt = Math.round(lastPaint - r.t0)
        }
        lastPaint = t
      }
      c?.()
    })
  r.reset = () => {
    lastPaint = r.t0 = performance.now()
    r.on = true
  }
  r.stop = () => {
    r.on = false
  }
  r.rebase = () => {
    lastPaint = performance.now()
  }
  const p = createPtyOutputProcessor({ onTitleChange() {}, onBell() {} } as any)
  const cb: any = {
    onData: (d: string, m: any) => {
      const st = m?.seq === undefined ? 'NOSEQ' : m.seq - (m.rawLength ?? d.length)
      if (st !== r.lastSeq) tr('LIVE from', st, 'after', r.lastSeq, 'len', d.length)
      if (m?.seq !== undefined) r.lastSeq = m.seq
      session.dataCallback(d, m)
    },
    onReplayData: (d: string, m: any) => {
      r.pushed++
      tr('PUSHED', m?.snapshotSeq)
      r.lastSeq = m?.snapshotSeq
      if (r.wait) {
        r.recovery.push(Math.round(performance.now() - r.wait))
        r.wait = 0
      }
      session.replayDataCallback(d, m)
    }
  }
  const real = session.writePtyOutputToXterm
  session.writePtyOutputToXterm = (d: string, ...a: any[]) => {
    r.live += d.length
    return real(d, ...a)
  }
  const rs: any = {
    streamId,
    terminal: name,
    acknowledgeOutput: true,
    outputPaused: false,
    pendingAckBytes: 0,
    heldAckBytes: 0,
    ackFlushTimer: null,
    snapshotChunks: [],
    snapshotBytes: 0,
    snapshotOverflowed: false,
    snapshotTarget: 'initial',
    snapshotInfo: null,
    initialSnapshotReceived: false,
    supportsOutputPause: true,
    supportsPausedOutputDropNotice: true,
    pendingSnapshotRequest: null,
    resyncInFlight: false,
    resyncPendingSend: false,
    resyncUnansweredTimeouts: 0,
    eventStreamIds: new Set(),
    resyncAttempts: 0,
    resyncTimer: null,
    watchdog: new Proxy({}, { get: () => () => () => {} }),
    callbacks: {
      onData: (d: string, m: any) => p.processData(d, cb, {}, m),
      onSnapshot: (d: string, m: any) => {
        if (d || m?.pendingEscapeTailAnsi) p.processData(d, cb, snapshotReplayOptions(m))
      },
      onOutputSkipped: () => (tr('SKIPPED'), p as any).noteSkippedOutput?.(),
      onPausedOutputDropped: () => (
        tr('PAUSED DROPPED'),
        session.handleRemotePausedOutputDropped()
      ),
      onError: (e: any) => {
        r.error = String(e)
      }
    }
  }
  let nextAsk = 1
  session.transport.serializeBufferOutcome = () =>
    new Promise((resolve, reject) => {
      if (rs.pendingSnapshotRequest || rs.resyncInFlight) {
        resolve({
          availability: { kind: 'retry-worthy', cause: 'resync-in-flight' },
          snapshot: null
        })
        return
      }
      const id = nextAsk++
      r.asks++
      tr('ASK')
      rs.pendingSnapshotRequest = {
        requestId: id,
        repaintsPane: true,
        timer: null,
        reject,
        resolve: (v: any) => {
          r.answers++
          tr('ANSWER', v.snapshot?.seq, JSON.stringify(v.availability))
          resolve(v)
        }
      }
      rx.sendFrame(
        streamId,
        TerminalStreamOpcode.SnapshotRequest,
        encodeTerminalStreamJson({ requestId: id, scrollbackRows: 5000 })
      )
    })
  const show = (on: boolean) => {
    tr('SHOW', on)
    session.deps.isVisibleRef.current = on
    if (rs.outputPaused === on)
      session.handleRemoteOutputPauseChanged(!on, rx.setOutputPaused(rs, !on), true)
    if (on) session.requestHiddenOutputRestoreIfNeeded()
  }
  const lines = (n: number) => {
    const b = terminal.buffer.active,
      o: number[] = []
    for (let y = Math.max(0, b.baseY + b.cursorY - n); y <= b.baseY + b.cursorY; y++) {
      const m = /^n(\d{9}) /.exec(b.getLine(y)?.translateToString(true) ?? '')
      if (m) o.push(+m[1]!)
    }
    return o
  }
  r.gapNow = false
  r.sample = () => {
    r.samples++
    const l = lines(400)
    if (l.some((x, i) => i > 0 && x !== l[i - 1]! + 1)) {
      r.gapSamples++
      tr(
        'GAP on screen',
        JSON.stringify(
          l.map((x, i) => (i > 0 && x !== l[i - 1]! + 1 ? [l[i - 1], x] : 0)).filter(Boolean)
        )
      )
    }
  }
  r.lines = lines
  r.gaps = () => {
    const l = lines(5000)
    return l.filter((x, i) => i > 0 && x !== l[i - 1]! + 1).length
  }
  Object.assign(r, { session, terminal, rs, show, p })
  views.push(r)
  return r
}
const T0 = () => Math.round(performance.now() - (f?.t0 ?? 0))
const tr = (...x: any[]) => {
  if (process.env.TRACE) console.error(T0(), ...x)
}
const rx: any = Object.create(RemoteRuntimeTerminalMultiplexer.prototype)
let sock: net.Socket
Object.assign(rx, {
  streams: new Map(),
  matchesCurrentEnvironmentRevision: () => true,
  isRegisteredStream: () => true,
  sendFrame: (id: number, op: number, payload: any) => {
    sock.write(JSON.stringify([id, op, Buffer.from(payload ?? []).toString('base64')]) + '\n')
    return true
  }
})
const QUIET = +(process.env.QUIET ?? 0)
const f = view(1, 'f', () => sock)
rx.streams.set(1, f.rs)
for (let i = 0; i < QUIET; i++) rx.streams.set(i + 2, view(i + 2, 'q' + i, () => sock).rs)
net
  .createServer((s) => {
    sock = s
    const parts: Buffer[] = []
    let have = 0
    s.on('data', (d) => {
      parts.push(d)
      have += d.length
      if (have < 4) return
      let b = Buffer.concat(parts)
      parts.length = 0
      while (b.length >= 4 && b.length >= 4 + b.readUInt32LE(0)) {
        const n = b.readUInt32LE(0)
        rx.handleBinary(new Uint8Array(b.subarray(4, 4 + n)))
        b = b.subarray(4 + n)
      }
      parts.push(b)
      have = b.length
    })
  })
  .listen(appPath, () => console.log('ready'))
if (process.env.LOCAL) void runLocal()
else
  process.stdin.once('data', async () => {
    f.reset()
    for (const v of views) v.reset()
    const every = setInterval(() => f.sample(), 250)
    const cpu0 = process.cpuUsage()
    const pushes = QUIET
      ? setInterval(() => {
          for (const v of views.slice(1))
            if (!v.wait) {
              v.wait = performance.now()
              sock.write(JSON.stringify([v.rs.streamId, -2, '']) + '\n')
            }
        }, 250)
      : null
    if (HIDE) {
      await sleep(2000)
      f.stop()
      f.show(false)
      await sleep(1000)
      f.show(true)
      f.rebase()
      f.on = true
      await sleep(SECS * 1000 - 3000)
    } else await sleep(SECS * 1000)
    const cpu = process.cpuUsage(cpu0)
    clearInterval(every)
    if (pushes) clearInterval(pushes)
    const atEnd = { asks: f.asks, pushed: f.pushed, live: f.live }
    f.stop()
    // COMPLETE: every line that the terminal holds is the flood's exact text, numbered without a hole, with at least MIN_LINES of them. one.mjs compares the last number with the one that was sent.
    const MIN_LINES = 1000,
      PAD = (' ' + 'the quick brown fox jumps over the lazy dog'.repeat(2)).slice(0, 81)
    const complete = (): [number, number] | null => {
      const b = f.terminal.buffer.active
      let next = -1,
        n = 0
      for (let y = b.baseY + b.cursorY; y >= 0; y--) {
        const text = b.getLine(y)?.translateToString(true) ?? ''
        if (!text && n === 0) continue
        const m = /^n(\d{9})/.exec(text)
        if (!m && y === 0 && n >= MIN_LINES) break
        if (!m || text !== 'n' + m[1] + PAD.trimEnd()) return null
        if (n > 0 && +m[1]! !== next - 1) return null
        next = +m[1]!
        n++
      }
      return n >= MIN_LINES ? [next + n - 1, n] : null
    }
    const t = performance.now()
    let settle = -1
    const want = () => {
      const l = f.lines(3)
      return l.at(-1) ?? 0
    }
    const seen: number[][] = []
    const wholes: number[][] = []
    let prev = -1,
      dirty = true
    f.terminal.onWriteParsed(() => {
      dirty = true
    })
    while (
      performance.now() - t < (process.env.LINK ? 60000 : 20000) &&
      (performance.now() - t - settle < (process.env.LINK ? 12000 : 3000) ||
        wholes.at(-1)?.[1] !== prev)
    ) {
      await sleep(5)
      if (dirty) {
        dirty = false
        const w = complete()
        if (w && wholes.at(-1)?.[1] !== w[0]) wholes.push([Math.round(performance.now() - t), ...w])
      }
      const w = want()
      if (w !== prev) {
        settle = Math.round(performance.now() - t)
        seen.push([settle, w])
      }
      prev = w
    }
    const wait: number[] = views
      .slice(1)
      .flatMap((v) => v.recovery)
      .sort((a, b) => a - b)
    const never = views.slice(1).filter((v) => v.wait).length
    console.log(
      JSON.stringify({
        asks: atEnd.asks,
        answers: f.answers,
        pushed: atEnd.pushed,
        liveMB: +(atEnd.live / 1e6).toFixed(1),
        staleMs: Math.round(f.maxStale),
        staleAt: f.staleAt,
        gapSamples: f.gapSamples + '/' + f.samples,
        endLine: prev,
        settleMs: settle,
        firstMs: seen.find(([, w]) => w === prev)?.[0],
        wholes: wholes.slice(-4),
        held: f.lines(5100).length,
        blankMs: seen.reduce(
          (n, [at, w], i) => n + (w === 0 ? (seen[i + 1]?.[0] ?? at!) - at! : 0),
          0
        ),
        seen: seen.slice(-6),
        gapsLeft: f.gaps(),
        appCpu: Math.round((cpu.user + cpu.system) / 1000),
        error: f.error,
        ...(QUIET
          ? {
              quiet: {
                n: wait.length,
                never,
                median: wait[wait.length >> 1],
                p95: wait[Math.floor(wait.length * 0.95)],
                max: wait.at(-1),
                stale: Math.round(Math.max(...views.slice(1).map((v) => v.maxStale)))
              }
            }
          : {})
      })
    )
    sock.write(JSON.stringify([1, -1, '']) + '\n')
    setTimeout(() => process.exit(0), 300)
  })

import { deliverTerminalDataWithDeferredCredit } from '@/lib/pane-manager/terminal-output/terminal-delivery-credit'
async function runLocal() {
  const RATE = +process.env.RATE! * 1e6,
    DELAY = +process.env.DELAY!
  let n = 0,
    seq = 0,
    text = '',
    pending = '',
    inFlight = 0,
    hidden = false,
    gated = false,
    pics = 0,
    sent = 0
  const pad = ' ' + 'the quick brown fox jumps over the lazy dog'.repeat(2).slice(0, 80) + '\r\n'
  ;(globalThis as any).window.api.pty.getMainBufferSnapshot = async () => {
    pics++
    f.asks++
    tr('ASK')
    await sleep(DELAY / 2)
    const t = text,
      q = seq
    await sleep(DELAY / 2)
    f.answers++
    tr('ANSWER', q)
    return {
      data: t.split('\r\n').slice(-1024).join('\r\n'),
      seq: q,
      cols: 100,
      rows: 24,
      pendingEscapeTailAnsi: '',
      pendingDeliveryStartSeq: seq - pending.length
    }
  }
  const cb: any = {
    onData: (d: string, m: any) => f.session.dataCallback(d, m),
    onReplayData: (d: string, m: any) => f.session.replayDataCallback(d, m)
  }
  const pump = () => {
    while (pending && inFlight < 512 * 1024) {
      const d = pending.slice(0, 65536)
      pending = pending.slice(65536)
      inFlight += d.length
      const end = seq - pending.length
      deliverTerminalDataWithDeferredCredit(
        () =>
          setTimeout(() => {
            inFlight -= d.length
            pump()
          }, 0),
        () => f.p.processData(d, cb, {}, { seq: end, rawLength: d.length })
      )
    }
  }
  const t0 = performance.now()
  let made = 0
  let on = true
  const make = () => {
    if (!on) return
    const due = ((performance.now() - t0) / 1000) * RATE
    let b = ''
    while (made < due && pending.length + b.length < 262144 && b.length < 262144) {
      const l = 'n' + String(n++).padStart(9, '0') + pad
      b += l
      made += l.length
    }
    if (made < due) made = Math.min(due, made + 0)
    if (b) {
      text = (text + b).slice(-400000)
      seq += b.length
      sent += b.length
      if (hidden) gated = true
      else pending += b
    }
    if (!hidden) pump()
    setTimeout(make, 2)
  }
  f.reset()
  const every = setInterval(() => f.sample(), 250)
  const cpu0 = process.cpuUsage()
  make()
  if (HIDE) {
    await sleep(2000)
    f.on = false
    hidden = true
    pending = ''
    f.session.deps.isVisibleRef.current = false
    await sleep(1000)
    hidden = false
    f.session.deps.isVisibleRef.current = true
    f.rebase()
    f.on = true
    if (gated) f.session.markHiddenOutputRestoreNeeded()
    f.session.requestHiddenOutputRestoreIfNeeded()
    await sleep(SECS * 1000 - 3000)
  } else await sleep(SECS * 1000)
  on = false
  const cpu = process.cpuUsage(cpu0)
  clearInterval(every)
  const end = { pics, live: f.live }
  f.on = false
  const t = performance.now()
  let prev = -1,
    still = 0,
    settle = 0
  while (performance.now() - t < 20000 && still < 40) {
    await sleep(100)
    const w = f.lines(3).at(-1) ?? 0
    if (w === prev) still++
    else {
      still = 0
      settle = Math.round(performance.now() - t)
    }
    prev = w
  }
  console.log(
    JSON.stringify({
      name: process.env.NAME,
      rt: 'local',
      rate: +process.env.RATE!,
      delay: DELAY,
      scen: process.env.SCEN,
      got: +(sent / 1e6 / SECS).toFixed(1),
      pictures: end.pics,
      cpu: 0,
      asks: f.asks,
      pushed: 0,
      liveMB: +(end.live / 1e6).toFixed(1),
      staleMs: Math.round(f.maxStale),
      staleAt: f.staleAt,
      gapSamples: f.gapSamples + '/' + f.samples,
      endLine: prev,
      settleMs: settle,
      gapsLeft: f.gaps(),
      appCpu: Math.round((cpu.user + cpu.system) / 1000),
      right: prev === n - 1
    })
  )
  process.exit(0)
}
