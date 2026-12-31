/* oxlint-disable curly, no-control-regex, no-unused-expressions, no-unused-vars, prefer-template, typescript/no-explicit-any -- throwaway measuring code, kept equal to the locally checked version */
import { createDiscardedPixelSizeQueryResponder } from '../../emulation/terminal-capability-replies'
import { appendFileSync } from 'node:fs'
import { Terminal } from '@xterm/xterm'
import * as replayGuard from '@/lib/pane-manager/terminal-replay/replay-guard'
import { afterEach, it, vi } from 'vitest'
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
import { bindHiddenStartupRendererQueryWrite } from '../output/hidden-startup-renderer-query-write'
import { createRequire } from 'node:module'
import {
  TerminalStreamOpcode,
  decodeTerminalStreamFrame,
  decodeTerminalStreamText,
  encodeTerminalStreamJson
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
  const terminal = new Terminal({ cols: 200, rows: 24, scrollback: 5000, allowProposedApi: true })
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
    terminalCapabilityRepliesDisposable: { replyPrimaryDeviceAttributesQuery() {} },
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
    respondToDiscardedPixelSizeQueries: (createDiscardedPixelSizeQueryResponder as any)(
      terminal,
      (d: string) => session.sendDesktopQueryReplyImmediate(d),
      () => session.terminalCapabilityRepliesDisposable.replyPrimaryDeviceAttributesQuery()
    ),
    observeStartupDraftPasteReadiness: quiet,
    observeLiveMode2031Chunk: quiet,
    takeHiddenStartupRendererQueryPendingForForeground: () => null,
    metaAfterConsumingCurrentChars: (m: unknown) => m,
    shouldSkipHiddenRendererOutput: () => false,
    schedulePendingStartupCommandDelivery: quiet,
    sendFocusedReattachFocusInAfterReplay: quiet,
    resetHiddenOutputRestoreIfPtyChanged: quiet,
    shouldAnswerPaneOscColorQueries: () => false,
    sendDesktopQueryReplyImmediate: quiet,
    isLatencySensitiveForegroundOutput: () => false,
    syncHiddenRendererPtyDelivery: quiet,
    scheduleReattachIdleAgentCursorReset: quiet,
    requestRemoteProgramRedraw: quiet,
    beforeTerminalOutputWrite: quiet,
    createReattachGridPush: () => ({ continuation: quiet, shouldContinue: () => true })
  })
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
const replies = (d: string, seen: string[]) => {
  for (const _ of d.matchAll(/\x1b\[\?[\d;]*c/g)) seen.push('reply')
  for (const _ of d.matchAll(/\x1b\[\d+;\d+R/g)) seen.push('cpr')
}
const watch = (t: any, seen: string[], muted = () => false) => {
  for (const id of [52, 7])
    t.parser.registerOscHandler(id, (d: string) => {
      if (!d.includes('?') && !muted()) seen.push(`osc${id}:${d}`)
      return true
    })
  t.onData((d: string) => {
    replies(d, seen)
  })
}
const processorOf = (seen: string[]) =>
  createPtyOutputProcessor({
    onTitleChange: (t: string) => seen.push(`title:${t}`),
    onBell: () => seen.push('bell'),
    onAgentStatus: (s: any) => seen.push(`status:${s.prompt}`)
  } as any)
async function run(all: string, from: number) {
  const wire: string[] = []
  ;(globalThis as any).__wire = wire
  const seen: string[] = []
  const { session, terminal, live } = pane(feat.local)
  const xwrite = terminal.write.bind(terminal)
  let held: any[] | null = null
  ;(terminal as any).write = (d: any, c: any) => {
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
  session.sendDesktopQueryReplyImmediate = (d: string) => {
    wire.push(`  answer ${JSON.stringify(d)}`)
    replies(d, seen)
  }
  terminal.resize(200, 24)
  watch(terminal, seen, () => {
    const g = replayGuard as any,
      r = session.deps.replayingPanesRef
    return g.isPaneParsingReplay ? g.isPaneParsingReplay(r, session.pane) : g.isPaneReplaying(r, 1)
  })
  session.terminalCapabilityRepliesDisposable = {
    replyPrimaryDeviceAttributesQuery() {
      seen.push('reply')
    }
  }
  const runtime: any = new OrcaRuntimeService(partialRuntimeStore({ getSettings: () => ({}) }))
  runtime.parts.ptyHost.setPtyController({
    write: (_i: string, d: string) => {
      replies(d, seen)
      return true
    },
    kill: () => true,
    getForegroundProcess: async () => null,
    getSize: () => ({ cols: 200, rows: 24 })
  } as any)
  markHiddenRendererPty('t1')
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
    pendingSnapshotRequest: null,
    resyncInFlight: false,
    resyncAttempts: 0,
    resyncTimer: null,
    watchdog: new Proxy({}, { get: () => () => () => {} }),
    callbacks: {
      onData: (d: string, m: any) => p.processData(d, cb, {}, m),
      onOutputSkipped: () => (p as any).noteSkippedOutput?.(),
      onSnapshot: (d: string, m: any) => {
        if (d || m?.pendingEscapeTailAnsi) p.processData(d, cb, snapshotReplayOptions(m))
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
  let fed = from
  const print = (t: string) => runtime.parts.ingestion.onPtyData('t1', t, Date.now())
  print(all.slice(0, from))
  const request: any = {
    streamId: 1,
    terminal: 't1',
    client: { id: 'd', type: 'desktop' },
    inputSessionId: 'i',
    capabilities: {
      ackOutput: 1,
      outputPause: 1,
      inputAck: 1,
      ...(process.env.OLDAPP ? {} : { coveredOutput: 1 })
    }
  }
  const s: any = await initializeMultiplexStream(state, request, 't1', () => {})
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
  const step = () => {
    let end = Math.min(all.length, fed + 1 + rnd(rnd(3) ? (feat.long ? 900 : 60) : 8))
    if (/[\ud800-\udbff]/.test(all[end - 1]!)) end += 1
    const part = all.slice(fed, end)
    fed = end
    print(part)
  }
  if (feat.local) return await runLocal()
  const first = publishMultiplexInitialSnapshot(state, request, s)
  if (feat.early)
    for (let i = rnd(8); i > 0; i--) {
      step()
      if (rnd(2)) await sleep(1)
    }
  await first
  net()
  s.ackWindowBytes = [1 << 20, 400, 60][rnd(3)]
  const ack = () =>
    state.handleSlotFrame(s, {
      streamId: 1,
      opcode: TerminalStreamOpcode.Ack,
      seq: 0,
      payload: encodeTerminalStreamJson({ bytes: s.ackInFlightBytes })
    })
  function hide() {
    const v = session.deps.isVisibleRef
    if (!feat.hide || rnd(5)) return
    v.current = !v.current
    wire.push(`VISIBLE ${v.current}`)
    if (v.current && rnd(3)) session.markHiddenOutputRestoreNeeded()
    if (v.current) session.requestHiddenOutputRestoreIfNeeded()
  }
  function exitShell() {
    if (process.env.NOEXIT) return
    const id = live.id!
    wire.push(`EXIT replaying ${session.hiddenRestore.replayingSnapshot?.seq}`)
    live.id = null
    session.writeHeldOutputOfEndedPty?.(id)
    session.handledExitPtyId = id
  }
  async function runLocal() {
    const parts: [string, number][] = []
    const send = (n = parts.length) => {
      while (n-- > 0 && parts.length) {
        const [d, q] = parts.shift()!
        p.processData(d, cb, {}, { seq: q, rawLength: d.length } as any)
      }
    }
    ;(globalThis as any).window.api.pty.getMainBufferSnapshot = async () => {
      const at = fed
      wire.push(`IMAGE TAKEN at ${at}`)
      const i = daemonImage(all.slice(0, at))
      if (rnd(2)) await sleep(rnd(5))
      return { ...(await i), pendingDeliveryStartSeq: at }
    }
    session.restoredSnapshot
    p.processData(all.slice(0, from), cb, {}, { seq: from, rawLength: from } as any)
    while (fed < all.length) {
      let end = Math.min(all.length, fed + 1 + rnd(rnd(3) ? (feat.long ? 900 : 60) : 8))
      if (/[\ud800-\udbff]/.test(all[end - 1]!)) end += 1
      parts.push([all.slice(fed, end), end])
      fed = end
      if (rnd(3)) send(rnd(4) ? undefined : 1)
      if (rnd(8) === 0) session.markHiddenOutputRestoreNeeded()
      hide()
      if (feat.stall && rnd(12) === 0) stall(900)
      if (feat.stall && rnd(6) === 0) await sleep(150)
      if (rnd(3) === 0) await sleep(rnd(4))
    }
    {
      const was = session.deps.isVisibleRef.current
      session.deps.isVisibleRef.current = true
      if (!was) session.requestHiddenOutputRestoreIfNeeded()
    }
    send()
    if (feat.exit) {
      if (rnd(2)) session.markHiddenOutputRestoreNeeded()
      if (rnd(2)) stall(30)
      for (let i = rnd(12); i > 0; i--) await sleep(1)
      exitShell()
    }
    await sleep(3000)
    p.flushPendingSideEffects()
    await sleep(50)
    await new Promise<void>((r) => terminal.write('', r))
    p.flushPendingSideEffects()
    const got = { seen, screen: cells(terminal), wire }
    session.restoreFlood.reset()
    session.disposed = true
    s.exitWaiterAbort?.abort()
    terminal.dispose()
    return got
  }
  while (fed < all.length) {
    step()
    if (rnd(3)) s.outputBatcher.flush()
    if (rnd(3)) net(rnd(4) ? undefined : 1)
    if (rnd(feat.stuck ? 25 : 2) === (feat.stuck ? 0 : 1)) ack()
    if (feat.resync && rnd(9) === 0) rx.requestResyncSnapshot(rs)
    hide()
    if (feat.stall && rnd(12) === 0) stall(900)
    if (feat.stall && rnd(6) === 0) await sleep(150)
    if (rnd(10) === 0) {
      s.outputBatcher.flush()
      s.ackPendingOutputOverflowed = true
      wire.push('PUSH')
      void state.sendAckRecoverySnapshot(s)
      if (feat.stuck && rnd(2)) {
        ack()
        void state.sendAckRecoverySnapshot(s)
      }
    }
    if (rnd(8) === 0) session.markHiddenOutputRestoreNeeded()
    if (rnd(3) === 0) await sleep(rnd(4))
  }
  {
    const was = session.deps.isVisibleRef.current
    session.deps.isVisibleRef.current = true
    if (!was) session.requestHiddenOutputRestoreIfNeeded()
  }
  s.outputBatcher.flush()
  if (feat.exit) {
    for (
      let i = 0;
      i < 60 &&
      (queue.length || s.ackPendingOutput.length || s.ackPendingOutputOverflowed || s.buffering);
      i++
    ) {
      ack()
      net()
      await sleep(1)
    }
    if (rnd(2)) session.markHiddenOutputRestoreNeeded()
    if (rnd(2)) stall(30)
    for (let i = rnd(12); i > 0; i--) {
      net()
      await sleep(1)
    }
    exitShell()
  }
  for (let i = 0, idle = 0; i < 150 && idle < 5; i++) {
    ack()
    net()
    p.flushPendingSideEffects()
    await sleep(4)
    idle =
      !queue.length &&
      !s.ackPendingOutput.length &&
      !session.hiddenRestore.inFlight &&
      !session.hiddenRestore.retryScheduled &&
      !session.reattachDeferral.active &&
      !session.hiddenRestoreQueue.chunks.length
        ? idle + 1
        : 0
  }
  if (process.env.SETTLE || feat.stall) {
    await sleep(2500)
    for (let i = 0; i < 20; i++) {
      ack()
      net()
      p.flushPendingSideEffects()
      await sleep(20)
    }
  }
  await new Promise<void>((r) => terminal.write('', r))
  p.flushPendingSideEffects()
  const got = { seen, screen: cells(terminal), wire }
  session.restoreFlood.reset()
  session.disposed = true
  s.exitWaiterAbort?.abort()
  terminal.dispose()
  return got
}
it('chain', async () => {
  await loadHeadlessEmulator()
  vi.spyOn(console, 'log').mockImplementation(() => {})
  const from1 = Number(process.env.FROM || 1),
    runs = Number(process.env.RUNS || 50)
  const sum: any = {}
  const list = process.env.SEEDS
    ? process.env.SEEDS.split(',').map(Number)
    : Array.from({ length: runs }, (_, i) => from1 + i)
  let k = 0
  for (const n of list) {
    k++
    seed = n * 7919
    for (let i = 0; i < 5; i++) rnd(9)
    feat = {}
    for (const f of ['early', 'resync', 'stuck', 'stall', 'long', 'exit', 'local', 'hide'])
      feat[f] = rnd(f === 'local' ? 5 : 3) === 0
    const on = Object.keys(feat)
      .filter((f) => feat[f])
      .join('+')
    const all = `start\r\n${program()}`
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
      g = await settle(run(all, 7))
    } catch (e) {
      if (process.env.DUMP)
        appendFileSync(
          process.env.OUTLOG! + '.' + n,
          JSON.stringify(feat) + '\n' + (globalThis as any).__wire.join('\n')
        )
      appendFileSync(process.env.OUTLOG!, `seed ${n} THROW ${(e as Error).stack?.slice(0, 400)}\n`)
      continue
    }
    vi.useRealTimers()
    const seen: string[] = []
    const t = new Headless({ cols: 200, rows: 24, scrollback: 5000, allowProposedApi: true })
    watch(t, seen)
    const p = processorOf(seen)
    p.processData(all.slice(7), { onData: () => {} } as any, {})
    await sleep(0)
    p.flushPendingSideEffects()
    await new Promise<void>((r) => t.write(all.replace(/\x1b\]9999;[^\x07]*\x07/g, ''), r))
    const norm = (l: string[]) =>
      [...l.filter((x) => x !== 'bell'), ...(l.includes('bell') ? ['bell'] : [])].sort()
    const a = norm(g.seen),
      b = norm(seen)
    const kinds: string[] = []
    const count = (l: string[], x: string) => l.filter((y) => y === x).length
    for (const x of new Set([...a, ...b])) {
      const d = count(a, x) - count(b, x)
      const k = x.split(':')[0]
      if (d) kinds.push(`${d < 0 ? 'lost' : 'extra'} ${k}`)
    }
    {
      const osc = (l: string[]) => l.filter((x) => x.startsWith('osc'))
      const w = osc(seen)
      const at = osc(g.seen)
        .map((x) => w.indexOf(x))
        .filter((i) => i >= 0)
      if (at.some((x, i) => i > 0 && x < at[i - 1]!)) kinds.push('ORDER')
    }
    const sg = g.screen.split('|'),
      sw = cells(t).split('|')
    if (
      sg.map((l: string) => l.split('~')[0]).join('|') !==
      sw.map((l: string) => l.split('~')[0]).join('|')
    )
      kinds.push('TEXT')
    const right = new Set(sw),
      texts = new Set(sw.map((l: string) => l.split('~')[0]))
    if (sg.some((l: string) => texts.has(l.split('~')[0]) && !right.has(l))) kinds.push('COLOR')
    t.dispose()
    const key = [...new Set(kinds)].sort()
    for (const k of key) sum[k] = (sum[k] ?? 0) + 1
    if (key.length) {
      appendFileSync(process.env.OUTLOG!, `seed ${n} ${key.join(', ')} [${on}]\n`)
      if (process.env.DUMP)
        appendFileSync(
          process.env.OUTLOG! + '.' + n + (process.env.SEEDS ? '-' + k : ''),
          `${JSON.stringify(all)}\ngot  ${JSON.stringify(a)}\nwant ${JSON.stringify(b)}\nGOT  ${g.screen}\nWANT ${cells(t)}\n${g.wire.join('\n')}\n`
        )
    }
  }
  appendFileSync(process.env.OUTLOG!, `TOTAL ${runs} ${JSON.stringify(sum)}\n`)
}, 3600000)
