/* oxlint-disable max-lines, curly, no-control-regex, no-unused-vars, prefer-template, typescript/no-explicit-any -- throwaway measuring code, kept equal to the locally checked version */
import {
  bindDesktopCapabilityReplyGate,
  installPaneCapabilityReplies
} from '../emulation/pane-capability-replies'
import { extractCompleteRendererQueryData } from '#shared/terminal/protocol/queries/terminal-reply-query-extraction'
import { appendFileSync } from 'node:fs'
import { Terminal } from '@xterm/xterm'
import * as replayGuard from '@/lib/pane-manager/terminal-replay/replay-guard'
import { afterEach, it, vi } from 'vitest'
import { PANE_TERMINAL_WINDOW_OPTIONS } from '@/lib/pane-manager/pane-terminal-options'
import { TerminalStreamPosition } from '../../pty-transport/delivery/terminal-stream-position'
import { bindForegroundOutputRefresh } from '../output/foreground-output-refresh'
import { bindLiveDataCallback } from '../output/live-data-callback'
import { bindWritePtyOutputToXterm } from '../output/write-pty-output-to-xterm'
import { RendererOrderedSequence } from '../output/renderer-ordered-sequence'
import { ReattachLiveDataDeferral } from '../output/reattach-live-data-deferral'
import { bindDeferredColdRestoreAndSnapshot } from '../deferred-cold-restore-and-snapshot'
import { bindHiddenOutputFloodRepaint } from './hidden-output-flood-repaint'
import { bindAbandonHiddenOutputRestore } from './hidden-output-restore-abandon'
import { bindHiddenOutputRestoreChunk } from './hidden-output-restore-chunk'
import { bindHiddenOutputRestoreDrain } from './hidden-output-restore-drain'
import { bindHiddenOutputRestoreRequest } from './hidden-output-restore-request'
import {
  bindHiddenOutputRestoreDemand,
  bindHiddenOutputRestoreReset,
  initializeHiddenOutputRestoreState
} from './hidden-output-restore-state'
import { bindHiddenOutputRestoreSnapshot } from './hidden-output-restore-snapshot'
import { bindSerializeHiddenOutputSnapshot } from './hidden-output-snapshot-serialize'
import { createTerminalStructuralReplayCoordinator } from '@/lib/pane-manager/terminal-replay/terminal-structural-replay-coordinator'
import { markTerminalPinnedViewport } from '@/lib/pane-manager/terminal-scroll/terminal-scroll-intent'
import { TerminalIdleCursorReset } from '../../emulation/terminal-idle-cursor-reset'

vi.mock('@/lib/pane-manager/terminal-fit/pane-fit', () => ({
  safeFit: () => {},
  safeFitAndThen: (_p: unknown, _k: string, next: () => void) => ({
    cancel: () => {},
    completion: new Promise<void>((r) =>
      setTimeout(() => {
        next()
        r()
      }, 3)
    )
  })
}))

vi.mock('#shared/terminal/stream/terminal-multiplex-flow-control', async (orig) => ({
  ...((await orig()) as object),
  ...(process.env.CAPS ? { TERMINAL_MULTIPLEX_PENDING_MAX_BYTES: 3000 } : {})
}))
vi.mock('./hidden-output-restore-limits', async (orig) => ({
  ...((await orig()) as object),
  ...(process.env.CAPS ? { HIDDEN_OUTPUT_RESTORE_PENDING_CHARS: 3000 } : {})
}))
import {
  bindHiddenRendererQueryAdmission,
  bindHiddenStartupRendererQueryWrite
} from '../output/hidden-startup-renderer-query-write'
vi.mock('../output/hidden-graphics-delivery', async (orig) => ({
  ...((await orig()) as object),
  hasHiddenGraphicsOutputGap: (_o: unknown, id: unknown) =>
    id !== null && (globalThis as any).__gfx === true
}))
import { createRequire } from 'node:module'
import {
  TerminalStreamOpcode,
  decodeTerminalStreamFrame,
  decodeTerminalStreamText,
  encodeTerminalStreamJson,
  encodeTerminalStreamText
} from '#shared/terminal/stream/terminal-stream-protocol'
import {
  _resetHiddenRendererPtyDeliveryGateForTest,
  markHiddenRendererPty
} from '../../../../../../main/ipc/pty/delivery/pty-hidden-delivery-gate'
import { HeadlessEmulator } from '../../../../../../main/daemon/emulation/headless-emulator'
import { partialRuntimeStore } from '../../../../../../main/runtime/construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../../../../../main/runtime/orca-runtime'
import { installMultiplexCleanup } from '../../../../../../main/runtime/rpc/methods/terminal/terminal-multiplex-cleanup'
import { installMultiplexFlowControl } from '../../../../../../main/runtime/rpc/methods/terminal/terminal-multiplex-flow-control'
import { installMultiplexFrameDelivery } from '../../../../../../main/runtime/rpc/methods/terminal/terminal-multiplex-frame-delivery'
import { installMultiplexSlotFrames } from '../../../../../../main/runtime/rpc/methods/terminal/terminal-multiplex-slot-frames'
import { initializeMultiplexStream } from '../../../../../../main/runtime/rpc/methods/terminal/terminal-multiplex-stream-initialization'
import { publishMultiplexInitialSnapshot } from '../../../../../../main/runtime/rpc/methods/terminal/terminal-multiplex-initial-snapshot'
import { RemoteRuntimeTerminalMultiplexer } from '@/runtime/hosted-terminals/streams/transport/remote-runtime-terminal-multiplexer'
import { createPtyOutputProcessor } from '../../pty-transport/output/pty-output-processor'
import { snapshotReplayOptions } from '../../pty-transport/remote-runtime/output/snapshot-replay-options'
import { loadHeadlessEmulator } from '../../../../../../main/daemon/emulation/headless-emulator-loader'
const { Terminal: Headless } = createRequire(import.meta.url)('@xterm/headless')
afterEach(() => {
  vi.restoreAllMocks()
  _resetHiddenRendererPtyDeliveryGateForTest()
})
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
function pane(local = false) {
  const terminal = new Terminal({
    cols: 200,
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

let seed = 1
const rnd = (n: number) => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff
  return Math.floor((seed / 0x7fffffff) * n) % n
}
async function daemonImage(text: string): Promise<any> {
  const d = new HeadlessEmulator({ cols: 200, rows: 24, scrollback: 1000 })
  await d.write(text)
  const s = d.getSnapshot()
  d.dispose()
  return {
    data: s.rehydrateSequences + s.snapshotAnsi,
    pendingEscapeTailAnsi: s.pendingEscapeTailAnsi,
    cols: 200,
    rows: 24,
    seq: text.length,
    source: 'headless'
  }
}
let feat: Record<string, boolean> = {}
function program(): string {
  let out = ''
  const n = process.env.CAPS ? 150 + rnd(250) : 12 + rnd(40)
  const bells = rnd(2)
  for (let i = 0; i < n; i++) {
    const id = `${i}x`
    if (rnd(4) === 0) out += QUERIES[rnd(QUERIES.length)]!
    out += [
      () => `w${i} `,
      () => `\x1b[3${rnd(7) + 1}mc${i}\x1b[0m `,
      () => `𝒳n${i}\r\n`,
      () => (bells ? '\x07' : `p${i} `),
      () => `\x1b]0;t${id}\x07`,
      () => `\x1b]52;c;${Buffer.from(id).toString('base64')}\x07`,
      () => `\x1b]7;file://h/d${id}\x1b\\`,
      () => `\x1b]9999;{"state":"working","prompt":"p${i}","agentType":"claude"}\x07`,
      () => `\x1b[c`,
      () => `\x1b[38;2;200;30;${i}mE${i}\x1b[0m `,
      () => `𝒳𝒳 `,
      () => `line ${i}\r\n`,
      () => `\x1b[6n`,
      () =>
        feat.long
          ? `\x1b]52;c;${Buffer.from(id + 'L'.repeat(process.env.CAPS ? 1200 : 4500)).toString('base64')}\x07`
          : `q${i} `
    ][rnd(14)]!()
  }
  return `${out}end`
}
const cells = (t: any) => {
  const b = t.buffer.active
  const r: string[] = []
  for (let y = 0; y <= b.baseY + b.cursorY; y++) {
    const l = b.getLine(y)
    let s = l.translateToString(true)
    let c = ''
    for (let x = 0; x < s.length; x++)
      c += String.fromCharCode(97 + (((l.getCell(x)?.getFgColor() ?? 0) + 1) % 26))
    r.push(`${s}~${c}`)
  }
  return r.join('|')
}
const KINDS: [string, RegExp, RegExp][] = [
  ['reply', /\x1b\[\?[\d;]*c/g, /\x1b\[0?c/g],
  ['cpr', /\x1b\[\d+;\d+R/g, /\x1b\[6n/g],
  ['size4', /\x1b\[4;\d+;\d+t/g, /\x1b\[14t/g],
  ['size6', /\x1b\[6;\d+;\d+t/g, /\x1b\[16t/g],
  ['color', /\x1b\]11;rgb/g, /\x1b\]11;\?/g],
  ['mode', /\$y/g, /\x1b\[\?2026\$p/g],
  ['da2', /\x1b\[>[\d;]*c/g, /\x1b\[>c/g],
  ['alive', /\x1b\[0n/g, /\x1b\[5n/g]
]
const QUERIES = [
  '\x1b[c',
  '\x1b[0c',
  '\x1b[14t',
  '\x1b[16t',
  '\x1b[c',
  '\x1b[14t',
  '\x1b[6n',
  '\x1b]11;?\x07',
  '\x1b[?2026$p',
  '\x1b[>c',
  '\x1b[5n'
]
const ANY_QUERY = /\x1b\[(?:0?c|1[46]t|6n|5n|>c|\?2026\$p)|\x1b\]11;\?\x07/g
const replies = (d: string, seen: string[]) => {
  for (const [kind, reply] of KINDS) for (const _ of d.match(reply) ?? []) seen.push(kind)
}
const unused = (d: string, seen: string[]) => {
  for (const _ of d.matchAll(/\x1b\[\?[\d;]*c/g)) seen.push('reply')
  for (const _ of d.matchAll(/\x1b\[\d+;\d+R/g)) seen.push('cpr')
}
const watch = (t: any, seen: string[], muted = () => false, answers = true) => {
  for (const id of [52, 7])
    t.parser.registerOscHandler(id, (d: string) => {
      if (!d.includes('?') && !muted()) {
        seen.push(`osc${id}:${d}`)
        if (process.env.XW) (globalThis as any).__wire?.push(`  GOT osc${id}:${d}`)
      }
      return true
    })
  if (answers)
    t.onData((d: string) => {
      if (!muted()) (t as any).__send(d)
    })
}
const processorOf = (seen: string[]) =>
  createPtyOutputProcessor({
    onTitleChange: (t: string) => seen.push(`title:${t}`),
    onBell: () => seen.push('bell'),
    onAgentStatus: (s: any) => seen.push(`status:${s.prompt}`)
  } as any)
/** Half of the time a block ends inside the next query, or right before or behind it. */
const cutAt = (all: string, fed: number, end: number) => {
  if (rnd(2)) return end
  ANY_QUERY.lastIndex = fed
  const q = ANY_QUERY.exec(all)
  return q && q.index < fed + 150
    ? Math.min(all.length, Math.max(fed + 1, q.index + rnd(q[0].length + 1)))
    : end
}
type Opt = {
  delay?: number
  unmarked?: boolean
  id: string
  old?: boolean
  slow: boolean
  hides: boolean
  window: number
  calm?: boolean
}
async function viewer(runtime: any, opt: Opt) {
  const kind = opt.id
  const wire: string[] = []
  const seen: string[] = []
  const kind0 = kind
  const { session, terminal, live } = pane(feat.local)
  const xwrite = terminal.write.bind(terminal)
  let held: any[] | null = null
  ;(terminal as any).write = (d: any, c: any) => {
    if (process.env.XW) wire.push(`XW ${JSON.stringify(typeof d === 'string' ? d : [...d])}`)
    if (held) held.push([d, c])
    else xwrite(d, c)
  }
  let stalls = 0
  const stall = (ms: number) => {
    if (held || stalls++ > 2) return
    wire.push(`STALL ${ms}`)
    held = []
    setTimeout(() => {
      const h = held!
      held = null
      wire.push('STALL END')
      for (const [d, c] of h) xwrite(d, c)
    }, ms)
  }
  session.transport.sendInputImmediate = (d: string) => {
    wire.push(`  answer ${JSON.stringify(d)}`)
    if (live.id === null) return false
    send(d)
    return true
  }
  const send = (d: string) => {
    const go = () => {
      wire.push(`  arrives ${JSON.stringify(d)}`)
      state.handleSlotFrame(s, {
        streamId: 1,
        opcode: TerminalStreamOpcode.Input,
        seq: 0,
        ...(opt.unmarked ? {} : { flags: 1 }),
        payload: encodeTerminalStreamText(d)
      })
    }
    if (opt.delay) setTimeout(go, opt.delay)
    else go()
  }
  runtime.__seen[opt.id] = seen
  terminal.resize(200, 24)
  watch(terminal, seen, () => {
    const g = replayGuard as any,
      r = session.deps.replayingPanesRef
    return g.isPaneParsingReplay ? g.isPaneParsingReplay(r, session.pane) : g.isPaneReplaying(r, 1)
  })
  const p = processorOf(seen)
  const cb: any = {
    onData: (d: string, m: any) => {
      wire.push(`LIVE ${JSON.stringify(d)} ${JSON.stringify(m)}`)
      session.dataCallback(d, m)
    },
    onReplayData: (d: string, m: any) => {
      wire.push(`PUSHED ${JSON.stringify(m)}`)
      session.replayDataCallback(d, m)
    }
  }
  ;(terminal as any).__send = (d: string) => send(d)
  const mutes: string[] = []
  const mute = (kind: string) => () => {
    const g = replayGuard as any,
      r = session.deps.replayingPanesRef
    if (g.isPaneParsingReplay ? g.isPaneParsingReplay(r, session.pane) : g.isPaneReplaying(r, 1)) {
      mutes.push(kind)
      wire.push(`  MUTED ${kind}`)
    }
    return false
  }
  for (const [id, kind] of [
    [{ final: 'c' }, 'reply'],
    [{ prefix: '>', final: 'c' }, 'da2'],
    [{ prefix: '?', intermediates: '$', final: 'p' }, 'mode']
  ] as any)
    terminal.parser.registerCsiHandler(id, mute(kind))
  terminal.parser.registerCsiHandler({ final: 'n' }, (q) => mute(q[0] === 6 ? 'cpr' : 'alive')())
  terminal.parser.registerCsiHandler({ final: 't' }, (q) => mute(q[0] === 14 ? 'size4' : 'size6')())
  terminal.parser.registerOscHandler(11, mute('color'))
  const real = session.writePtyOutputToXterm
  session.writePtyOutputToXterm = (d: string, ...r: any[]) => {
    wire.push(`  write ${JSON.stringify(d)}`)
    return real(d, ...r)
  }
  const rr = session.writeReplayData
  session.writeReplayData = (d: string, ...r: any[]) => {
    wire.push(`  replay ${JSON.stringify(d.slice(-60))}`)
    return rr(d, ...r)
  }
  const rx: any = Object.create(RemoteRuntimeTerminalMultiplexer.prototype)
  const rs: any = {
    streamId: 1,
    terminal: 't1',
    acknowledgeOutput: false,
    outputPaused: false,
    pendingAckBytes: 0,
    heldAckBytes: 0,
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
    resyncAttempts: 0,
    resyncTimer: null,
    watchdog: new Proxy({}, { get: () => () => () => {} }),
    callbacks: {
      onData: (d: string, m: any) => p.processData(d, cb, {}, m),
      onSnapshot: (d: string, m: any) => {
        if (d || m?.pendingEscapeTailAnsi) p.processData(d, cb, snapshotReplayOptions(m))
      },
      onOutputSkipped: () => (p as any).noteSkippedOutput?.(),
      onPausedOutputDropped: () => {
        wire.push('PAUSED OUTPUT DROPPED')
        ;(p as any).noteDroppedOutput?.()
        session.handleRemotePausedOutputDropped()
      },
      onError: (e: any) => seen.push(`error ${e}`)
    }
  }
  Object.assign(rx, {
    streams: new Map([[1, rs]]),
    matchesCurrentEnvironmentRevision: () => true,
    sendFrame: (_s: number, opcode: number, payload: any) => {
      wire.push(`TO HOST ${opcode}`)
      void state.handleSlotFrame(s, { streamId: 1, opcode, seq: 0, payload })
      return true
    },
    isRegisteredStream: () => true
  })
  const queue: Uint8Array[] = []
  let nextAsk = 1
  const state: any = {
    runtime,
    streams: new Map(),
    pendingPtyWaitControllers: new Map(),
    registerBinaryStreamHandler: () => () => {},
    ackTotalWindowBytes: 8 << 20,
    ackTotalInFlightBytes: 0,
    ackTotalHoldbackBytes: 0,
    linkEstimate: { enabled: false },
    cursor: 1,
    emit() {},
    sendBinary: (b: Uint8Array) => {
      queue.push(b.slice())
      return true
    }
  }
  const net = (n = queue.length) => {
    while (n-- > 0 && queue.length) rx.handleBinary(queue.shift()!)
  }
  installMultiplexFrameDelivery(state)
  installMultiplexFlowControl(state)
  installMultiplexCleanup(state)
  installMultiplexSlotFrames(state)
  const request: any = {
    streamId: 1,
    terminal: 't1',
    client: { id: opt.id, type: 'desktop' },
    inputSessionId: 'i',
    capabilities: {
      ackOutput: 1,
      outputPause: 1,
      ...(feat.notice ? { outputPauseDropNotice: 1 } : {}),
      inputAck: 1,
      ...(opt.unmarked ? {} : { inputQueryReplyFlag: 1 }),
      ...(process.env.OLDAPP || opt.old ? {} : { coveredOutput: 1 })
    }
  }
  const s: any = await initializeMultiplexStream(state, request, 't1', () => {})
  vi.spyOn(runtime.parts.records, 'resolveLiveLeafForHandle').mockReturnValue({
    ptyId: 't1'
  } as any)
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
      wire.push('ASK')
      rs.pendingSnapshotRequest = {
        requestId: id,
        repaintsPane: true,
        timer: null,
        reject,
        resolve: (v: any) => {
          wire.push(
            `ANSWER ${v.snapshot?.seq} ${JSON.stringify(v.snapshot?.pendingEscapeTailAnsi)}`
          )
          resolve(v)
        }
      }
      rx.sendFrame(
        1,
        TerminalStreamOpcode.SnapshotRequest,
        encodeTerminalStreamJson({ requestId: id })
      )
    })
  function shown(on: boolean) {
    ;(globalThis as any).__gfx = feat.gfx === true && !on
    if (feat.pause && !feat.local && rs.outputPaused === on) {
      if (!feat.notice) rs.supportsPausedOutputDropNotice = false
      session.handleRemoteOutputPauseChanged(!on, rx.setOutputPaused(rs, !on), feat.notice)
    }
  }
  const ack = () =>
    state.handleSlotFrame(s, {
      streamId: 1,
      opcode: TerminalStreamOpcode.Ack,
      seq: 0,
      payload: encodeTerminalStreamJson({ bytes: s.ackInFlightBytes })
    })
  const show = (on: boolean) => {
    const v = session.deps.isVisibleRef
    if (v.current === on) return
    v.current = on
    wire.push(`VISIBLE ${on}`)
    shown(on)
    if (on) {
      if (rnd(3)) session.markHiddenOutputRestoreNeeded()
      session.requestHiddenOutputRestoreIfNeeded()
    }
  }
  return {
    opt,
    seen,
    wire,
    session,
    terminal,
    s,
    state,
    request,
    net,
    ack,
    show,
    rx,
    rs,
    p,
    queue,
    turn() {
      if (rnd(3)) s.outputBatcher.flush()
      if (opt.calm) {
        s.outputBatcher.flush()
        net()
        ack()
        return
      }
      if (rnd(3)) net(rnd(4) ? undefined : 1)
      if (rnd(opt.slow ? 25 : 2) === (opt.slow ? 0 : 1)) ack()
      if (feat.resync && rnd(9) === 0) rx.requestResyncSnapshot(rs)
      if (opt.hides && !rnd(5)) show(!session.deps.isVisibleRef.current)
      if (feat.stall && rnd(12) === 0) stall(900)
      if (rnd(10) === 0) {
        s.outputBatcher.flush()
        s.ackPendingOutputOverflowed = true
        wire.push('PUSH')
        void state.sendAckRecoverySnapshot(s)
      }
      if (rnd(8) === 0) session.markHiddenOutputRestoreNeeded()
    },
    idle: () =>
      !queue.length &&
      !s.ackPendingOutput.length &&
      !session.hiddenRestore.inFlight &&
      !session.hiddenRestore.retryScheduled &&
      !session.reattachDeferral.active &&
      !session.hiddenRestoreQueue.chunks.length,
    end() {
      session.restoreFlood.reset()
      session.disposed = true
      s.exitWaiterAbort?.abort()
      terminal.dispose()
    }
  }
}
async function run(all: string, from: number) {
  const host: string[] = []
  const wire: string[] = []
  const runtime: any = new OrcaRuntimeService(partialRuntimeStore({ getSettings: () => ({}) }))
  {
    const live = runtime.parts.screens.headlessLiveOutput,
      real = live.answerYieldedQueries.bind(live)
    live.answerYieldedQueries = (id: string, data: string) => {
      const st = live.models.live.get(id)
      if (st)
        st.writeChain = st.writeChain.then(() => {
          if (st.emulator.partialEscapeTailAnsi !== '') {
            wire.push(`  HOST SKIPS ${JSON.stringify(data)}`)
          }
        })
      real(id, data)
    }
  }
  runtime.parts.ptyHost.setPtyController({
    write: (_i: string, d: string) => {
      replies(d, host)
      answers.push([d, ++clock])
      return true
    },
    kill: () => true,
    getForegroundProcess: async () => null,
    getSize: () => ({ cols: 200, rows: 24 })
  } as any)
  markHiddenRendererPty('t1')
  runtime.__seen = {}
  let clock = 0
  const answers: [string, number][] = []
  const askedAt: number[] = []
  vi.spyOn(runtime.parts.input, 'sendTerminal').mockImplementation(
    async (handle: any, action: any) => {
      replies(action.text, runtime.__seen.d1)
      answers.push([action.text, ++clock])
      wire.push(`WRITTEN ${JSON.stringify(action.text)}`)
      return { handle, accepted: true, bytesWritten: 1 }
    }
  )
  const right: string[] = []
  {
    const ref = new Headless({ cols: 200, rows: 24, scrollback: 1000, allowProposedApi: true })
    ref.onData((d: string) => {
      for (const [p] of d.matchAll(/\x1b\[\d+;\d+R/g)) right.push(p)
    })
    await new Promise<void>((r) => ref.write(all, r))
    ref.dispose()
  }
  const asks = [...all.matchAll(/\x1b\[6n/g)].map((m) => m.index! + 4)
  let fed = from
  const print = (t: string) => {
    clock++
    while (askedAt.length < asks.length && asks[askedAt.length]! <= fed) askedAt.push(clock)
    runtime.parts.ingestion.onPtyData('t1', t, Date.now())
  }
  print(all.slice(0, from))
  vi.spyOn(runtime.parts.queries, 'readTerminal').mockResolvedValue({ tail: [] } as any)
  vi.spyOn(runtime.parts.records, 'resolveLiveLeafForHandle').mockReturnValue({
    ptyId: 't1'
  } as any)
  let last = 0,
    takes = 0,
    tookAt = -1
  const start = seed
  const take = async () => {
    takes = tookAt === fed ? takes + 1 : 0
    tookAt = fed
    let h = (start ^ Math.imul(fed + 1, 2654435761) ^ Math.imul(takes + 1, 40503)) & 0x7fffffff
    const rnd = (n: number) => {
      h = (Math.imul(h, 1103515245) + 12345) & 0x7fffffff
      return Math.floor((h / 0x7fffffff) * n) % n
    }
    for (let i = 0; i < 4; i++) rnd(3)
    const at =
      rnd(12) === 0 ? fed : Math.max(last, Math.min(all.length, fed + (rnd(2) ? 0 : rnd(60))))
    last = Math.max(last, at)
    wire.push(`IMAGE TAKEN at ${at}, fed ${fed}`)
    const i = daemonImage(all.slice(0, at))
    if (rnd(2)) await sleep(rnd(4))
    return await i
  }
  vi.spyOn(runtime.parts.screens, 'serializeTerminalBuffer').mockImplementation(take as any)
  vi.spyOn(runtime.parts.screens, 'serializeAuthoritativeTerminalBuffer').mockImplementation(
    take as any
  )
  const mode = MODE
  const slow = () => rnd(2) === 0
  const win = () => [1 << 20, 400, 60][rnd(3)]!
  const vs = [
    await viewer(runtime, { id: 'd1', slow: slow(), hides: feat.hide === true, window: win() }),
    await viewer(runtime, {
      id: 'd2',
      delay: Number(process.env.DELAY || 0),
      unmarked: Boolean(process.env.UNMARKED),
      old: mode === 'old' || Boolean(process.env.UNMARKED),
      calm: mode === 'calm',
      slow: slow(),
      hides: mode === 'hides',
      window: mode === 'calm' ? 1 << 20 : win()
    })
  ]
  if (mode === 'paused') vs[1]!.rx.setOutputPaused(vs[1]!.rs, true)
  const step = () => {
    let end = cutAt(
      all,
      fed,
      Math.min(all.length, fed + 1 + rnd(rnd(3) ? (feat.long ? 900 : 60) : 8))
    )
    if (/[\ud800-\udbff]/.test(all[end - 1]!)) end += 1
    const part = all.slice(fed, end)
    fed = end
    print(part)
  }
  const firsts = vs.map((v) => publishMultiplexInitialSnapshot(v.state, v.request, v.s))
  if (feat.early)
    for (let i = rnd(8); i > 0; i--) {
      step()
      if (rnd(2)) await sleep(1)
    }
  await Promise.all(firsts)
  for (const v of vs) {
    v.net()
    v.s.ackWindowBytes = v.opt.window
  }
  while (fed < all.length) {
    step()
    for (const v of vs) v.turn()
    if (rnd(3) === 0) await sleep(rnd(4))
  }
  vs[0]!.show(true)
  if (mode === 'hides') vs[1]!.show(true)
  for (const v of vs) v.s.outputBatcher.flush()
  for (let i = 0, idle = 0; i < 150 && idle < 5; i++) {
    for (const v of vs) {
      v.ack()
      v.net()
      v.p.flushPendingSideEffects()
    }
    await sleep(4)
    idle = vs.every((v) => v.idle()) ? idle + 1 : 0
  }
  await sleep(2500 + Number(process.env.DELAY || 0))
  for (let i = 0; i < 20; i++) {
    for (const v of vs) {
      v.ack()
      v.net()
    }
    await sleep(20)
  }
  for (const v of vs) await new Promise<void>((r) => v.terminal.write('', r))
  const got = {
    host,
    seen: vs.map((v) => v.seen),
    wire: [
      ...wire,
      'HOST ' + JSON.stringify(host),
      ...vs.flatMap((v) => [`=== ${v.opt.id} ${JSON.stringify(v.opt)}`, ...v.wire])
    ]
  }
  const cprs = answers.flatMap(([d, t]) =>
    [...d.matchAll(/\x1b\[\d+;\d+R/g)].map(([p]) => [p, t] as const)
  )
  const mix = { n: asks.length, flushWrong: 0, flushNone: 0, fifoWrong: 0 }
  let p = -1
  asks.forEach((_, i) => {
    p = Math.max(
      p + 1,
      cprs.findIndex(([, t]) => t >= askedAt[i]!) === -1
        ? cprs.length
        : cprs.findIndex(([, t]) => t >= askedAt[i]!)
    )
    if (!cprs[p]) mix.flushNone++
    else if (cprs[p]![0] !== right[i]) mix.flushWrong++
    if (cprs[i] && cprs[i]![0] !== right[i]) mix.fifoWrong++
  })
  for (const v of vs) v.end()
  return { ...got, mix }
}
let MODE = ''
const MODES = ['both', 'both', 'hides', 'paused', 'calm', 'old']
it('chain', async () => {
  await loadHeadlessEmulator()
  vi.spyOn(console, 'log').mockImplementation(() => {})
  const from1 = Number(process.env.FROM || 1),
    runs = Number(process.env.RUNS || 50)
  const sum: any = {}
  const list = process.env.SEEDS
    ? process.env.SEEDS.split(',').map(Number)
    : Array.from({ length: runs }, (_, i) => from1 + i)
  for (const n of list) {
    seed = n * 7919
    for (let i = 0; i < 5; i++) rnd(9)
    feat = {}
    for (const f of ['early', 'resync', 'stall', 'long', 'hide']) feat[f] = rnd(3) === 0
    feat.pause = feat.notice = true
    MODE = MODES[n % MODES.length]!
    const used = new Set<string>()
    const at0 = 7
    const kindOf = (q: string) => KINDS.find(([, , query]) => new RegExp(query.source).test(q))![0]
    const text = program().replace(ANY_QUERY, (q) => {
      const k = kindOf(q)
      if (process.env.WQ ? rnd(3) === 0 : used.has(k) || rnd(3)) return ''
      used.add(k)
      return q
    })
    const all = `start\r\n${text}`
    vi.useFakeTimers({ now: 1e12 })
    const settle = async (work: Promise<any>) => {
      let done = false
      const w = work.finally(() => {
        done = true
      })
      w.catch(() => {})
      for (let i = 0; !done && i < 60000; i++) await vi.advanceTimersByTimeAsync(1)
      if (!done) throw new Error('STUCK')
      return await w
    }
    let g: any
    try {
      g = await settle(run(all, at0))
    } catch (e) {
      appendFileSync(process.env.OUTLOG!, `seed ${n} THROW ${(e as Error).stack?.slice(0, 400)}\n`)
      vi.useRealTimers()
      continue
    }
    vi.useRealTimers()
    const kinds: string[] = []
    if (process.env.RAWLOG)
      appendFileSync(
        process.env.RAWLOG,
        JSON.stringify({
          seed: n,
          asked: KINDS.map(([k, , query]) => [k, (text.match(query) ?? []).length]).filter(
            ([, x]) => x
          ),
          answers: [g.host, ...g.seen].flat().filter((x: string) => KINDS.some(([k]) => k === x))
        }) + '\n'
      )
    for (const [k, v] of Object.entries(g.mix))
      sum[`CPR ${k}`] = (sum[`CPR ${k}`] ?? 0) + (v as number)
    for (const k of used) {
      const c = [g.host, ...g.seen].map((l: string[]) => l.filter((x) => x === k).length)
      const t = c.reduce((a, b) => a + b, 0)
      const want = (text.match(new RegExp(KINDS.find(([x]) => x === k)![2].source, 'g')) ?? [])
        .length
      const name = `${t < want ? 'nobody' : t === want ? 'once' : 'twice'} ${k}`
      if (process.env.WQ) {
        sum[`QUERIES ${k}`] = (sum[`QUERIES ${k}`] ?? 0) + want
        sum[`MISSING ${k}`] = (sum[`MISSING ${k}`] ?? 0) + Math.max(0, want - t)
        sum[`EXTRA ${k}`] = (sum[`EXTRA ${k}`] ?? 0) + Math.max(0, t - want)
      }
      kinds.push(name)
      sum[`${MODE} ${name}`] = (sum[`${MODE} ${name}`] ?? 0) + 1
      if (c.some((x) => x > want)) kinds.push(`DOUBLE ${k}`)
    }
    appendFileSync(
      process.env.OUTLOG!,
      `seed ${n} ${kinds.sort().join(', ')} [${MODE}+${Object.keys(feat)
        .filter((f) => feat[f] && f !== 'pause' && f !== 'notice')
        .join('+')}]\n`
    )
    if (process.env.DUMP)
      appendFileSync(
        process.env.OUTLOG! + '.' + n,
        `${JSON.stringify(all)}\n${g.wire.join('\n')}\n`
      )
  }
  appendFileSync(process.env.OUTLOG!, `TOTAL ${runs} ${JSON.stringify(sum)}\n`)
}, 3600000)
