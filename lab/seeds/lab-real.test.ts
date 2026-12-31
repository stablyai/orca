/* oxlint-disable max-lines, curly, no-control-regex, no-unused-expressions, no-unused-vars, prefer-template, typescript/no-explicit-any, unicorn/prefer-regexp-test -- throwaway measuring code, kept equal to the locally checked version */
import {
  bindDesktopCapabilityReplyGate,
  installPaneCapabilityReplies
} from '../emulation/pane-capability-replies'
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
vi.mock('#shared/terminal/replay/terminal-scrollback-policy', async (orig) => ({
  ...((await orig()) as object),
  ...(process.env.CAPS ? { terminalOutputBacklogCapChars: () => 3000 } : {})
}))
vi.mock('../../../../../../main/pty/delivery/constants', async (orig) => ({
  ...((await orig()) as object),
  ...(process.env.CAPS
    ? {
        PTY_RENDERER_IN_FLIGHT_HIGH_WATER_CHARS: 1500,
        PTY_RENDERER_INTERACTIVE_RESERVE_CHARS: 500,
        PTY_RENDERER_ACTIVE_PTY_IN_FLIGHT_RESERVE_CHARS: 500
      }
    : {})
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
  encodeTerminalStreamJson
} from '#shared/terminal/stream/terminal-stream-protocol'
import {
  _resetHiddenRendererPtyDeliveryGateForTest,
  markHiddenRendererPty
} from '../../../../../../main/pty/delivery/pty-hidden-delivery-gate'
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
import { restoredSnapshotPaintsPrintableContent } from '../../snapshots/restored-snapshot-coverage'
import { disposeRemoteTerminalStreamState } from '@/runtime/hosted-terminals/streams/remote-terminal-stream-disposal'
import { snapshotReplayOptions } from '../../pty-transport/remote-runtime/output/snapshot-replay-options'
import { loadHeadlessEmulator } from '../../../../../../main/daemon/emulation/headless-emulator-loader'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { createPtyIpcSession } from '../../../../../../main/ipc/pty/session'
import { wirePtyIpcSession } from '../../../../../../main/ipc/pty/delivery/wire-session'
import { installPtyResizeVisibilityIpc } from '../../../../../../main/ipc/pty/ipc/resize-visibility'
import { installPtySnapshotIpcHandlers } from '../../../../../../main/ipc/pty/ipc/snapshot'
import { bindProviderListeners } from '../../../../../../main/ipc/pty/provider/bind-listeners'
import { serializeProviderBufferFromRuntimeController } from '../../../../../../main/ipc/pty/runtime/provider-buffer-snapshot'
import { setPtyHostBindings } from '../../../../../../main/runtime/terminal/pty/pty-host-bindings'
import { setLocalPtyProvider } from '../../../../../../main/providers/pty/registry'
import { ptyOwnership } from '../../../../../../main/providers/pty/ownership-state'
import {
  activeRendererPtys,
  providerSnapshotRequiredPtys,
  ptySizes,
  rendererVisibilityKnownPtys,
  visibleRendererPtys,
  visibleRendererPtySince
} from '../../../../../../main/pty/delivery/visibility-state'
import { salvageDroppedDaemonStreamQueries } from '../../../../../../main/daemon/transport/stream/daemon-stream-query-salvage'
import { reattachPtyDispatcherPushListeners } from '../../pty-transport/delivery/pty-dispatcher'
import { createIpcPtySessionHandlers } from '../../pty-transport/ipc/ipc-pty-session-handlers'
import {
  releaseRendererPtyVisibilityClaim,
  setRendererPtyVisibilityClaim
} from '../../pty-transport/delivery/pty-renderer-delivery-claims'
import { requestTerminalBacklogRecovery } from '@/lib/pane-manager/terminal-output/pane-terminal-output-scheduler'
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
  const syncReal = session.syncHiddenRendererPtyDelivery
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
  return { session, terminal, asks, live, syncReal }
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
let weighted = false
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
const replies2 = (d: string, l: string[]) => {
  for (const [kind, , query] of KINDS) for (const _ of d.match(query) ?? []) l.push(kind)
}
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
        if (process.env.XW?.includes('1')) (globalThis as any).__wire?.push(`  GOT osc${id}:${d}`)
      }
      return true
    })
  if (answers)
    t.onData((d: string) => {
      if (!muted()) replies(d, seen)
    })
}
let runNumber = 0
/** A local pane over the product's own delivery on both sides of the channel; the lab supplies shell, user and channel. */
async function runReal(all: string, n: number) {
  const wire: string[] = []
  ;(globalThis as any).__wire = wire
  const states: Record<string, number> = {}
  const note = (w: string) => {
    states[w] = (states[w] ?? 0) + 1
    wire.push(w)
  }
  const seen: string[] = []
  const mutes: string[] = []
  // What happens when is fixed before the panes can influence it; the length of a picture's way has its own draws.
  let h1 = (n * 48271 + 11) & 0x7fffffff
  const plan = (k: number) => {
    h1 = (Math.imul(h1, 1103515245) + 12345) & 0x7fffffff
    return Math.floor((h1 / 0x7fffffff) * k) % k
  }
  let asksSoFar = 0
  const lag = (k: number) => {
    let h = (Math.imul(n, 2654435761) ^ Math.imul(++asksSoFar, 40503)) & 0x7fffffff
    for (let i = 0; i < 3; i++) h = (Math.imul(h, 1103515245) + 12345) & 0x7fffffff
    return Math.floor((h / 0x7fffffff) * k) % k
  }
  const { session, terminal, live, syncReal } = pane(true)
  const id = `local-pty-${n}-${++runNumber}`
  live.id = id
  const heard: Record<string, Set<any>> = ((globalThis as any).__heard ??= {})
  const ear = (channel: string) => (f: any) => {
    ;(heard[channel] ??= new Set()).add(f)
    return () => heard[channel]!.delete(f)
  }
  const toApp: [string, any][] = []
  const toMain: [() => void, (() => void)?][] = []
  let handlers: Record<string, any> = {},
    listeners: Record<string, any[]> = {}
  let sender: any = null
  const post = (channel: string, args?: any) => {
    const to = listeners
    toMain.push([() => (to[channel] ?? []).forEach((f) => f({ sender }, args))])
  }
  const invoke = (channel: string, args: any) =>
    new Promise((resolve, reject) => {
      const lost = () => reject(new Error('port closed'))
      toMain.push([
        async () => {
          const from = sender
          const value = await handlers[channel]({ sender }, args)
          if (from === sender) toApp.push(['', [() => resolve(value), lost]])
          else lost()
        },
        lost
      ])
    })
  Object.assign((globalThis as any).window.api.pty, {
    onData: ear('pty:data'),
    onReplay: ear('pty:replay'),
    onExit: ear('pty:exit'),
    onModelRestoreNeeded: ear('pty:modelRestoreNeeded'),
    onHiddenOutputActivity: ear('pty:hiddenOutputActivity'),
    onDeliveryReset: ear('reset'),
    onDeliveryResyncRequest: ear('pty:deliveryResyncRequest'),
    onWriteUnavailable: ear('pty:writeUnavailable'),
    rendererDispatcherReady: () => post('pty:rendererDispatcherReady'),
    respondDeliveryResync: (r: any) => post('pty:deliveryResyncResponse', r),
    ackData: (i: string, charCount: number, processedChars: number) =>
      post('pty:ackData', { id: i, charCount, processedChars }),
    setHiddenRendererPty: (i: string, hidden: boolean, retainGraphics: any, retainTail: any) =>
      post('pty:setHiddenRendererPty', { id: i, hidden, retainGraphics, retainTail }),
    setRendererPtyVisible: (i: string, visible: boolean) =>
      post('pty:setRendererPtyVisible', { id: i, visible }),
    setPtyDeliveryInterest: (i: string, interested: boolean) =>
      post('pty:setPtyDeliveryInterest', { id: i, interested }),
    ackHiddenOutputRestoreApplied: (i: string, hiddenDropEpisode: any) =>
      post('pty:hiddenOutputRestoreApplied', { id: i, hiddenDropEpisode }),
    getMainBufferSnapshot: (i: string, opts: any) => {
      wire.push('ASK')
      return invoke('pty:getMainBufferSnapshot', { id: i, opts })
    }
  })
  let fed = 0,
    failNext = false,
    away = false
  let provider: any = null,
    runtime: any = null
  const settings: any = {}
  /** A main process; with `resumed` it is a new one that finds the shell still running. */
  const host = async (resumed: boolean) => {
    _resetHiddenRendererPtyDeliveryGateForTest()
    for (const known of [
      activeRendererPtys,
      visibleRendererPtys,
      rendererVisibilityKnownPtys,
      providerSnapshotRequiredPtys,
      visibleRendererPtySince,
      ptySizes
    ])
      known.delete(id)
    handlers = {}
    listeners = {}
    const mine: any = {
      id: 1000 + ++runNumber,
      isDestroyed: () => sender !== mine,
      on: () => mine,
      once: () => mine,
      removeListener: () => mine,
      send: (channel: string, payload: any) => {
        if (sender !== mine) return
        if (failNext && channel === 'pty:data' && fed < all.length) {
          failNext = false
          note('SEND FAILS')
          throw new Error('disposed')
        }
        if (payload?.droppedOutput) note('droppedOutput')
        if (payload?.midEscape) note(`midEscape ${payload.midEscape}`)
        if (payload?.background) note('background')
        toApp.push([channel, structuredClone(payload)])
      }
    }
    sender = mine
    const win: any = {
      webContents: mine,
      isDestroyed: () => sender !== mine,
      isFocused: () => true,
      isVisible: () => true,
      isMinimized: () => false
    }
    const own = { handlers, listeners }
    setPtyHostBindings({
      ipc: {
        handle: (c: string, f: any) => (own.handlers[c] = f),
        on: (c: string, f: any) => (own.listeners[c] ??= []).push(f),
        removeHandler: (c: string) => delete own.handlers[c],
        removeAllListeners: (c: string) => delete own.listeners[c]
      } as any,
      resolveFullTrustWindowOfSender: () => win
    })
    const told: Record<string, any> = {}
    const listen = (k: string) => (f: any) => {
      told[k] = f
      return () => {}
    }
    provider = {
      told,
      hasPty: () => true,
      onData: listen('data'),
      onExit: listen('exit'),
      onBackgroundStreamEvent: listen('event'),
      onWriteUnavailable: listen('write'),
      write: () => true,
      resize: () => {},
      acknowledgeDataEvent: () => {},
      setPtyBackgrounded: () => {},
      pauseProducer: () => {},
      resumeProducer: () => {},
      getBufferSnapshot: async () => {
        const at = fed
        wire.push(`DAEMON IMAGE at ${at}`)
        const image = daemonImage(all.slice(0, at))
        await sleep(lag(6))
        return await image
      }
    }
    setLocalPtyProvider(provider)
    ptyOwnership.set(id, LOCAL_EXECUTION_HOST_ID)
    runtime = new OrcaRuntimeService(partialRuntimeStore({ getSettings: () => settings }))
    runtime.parts.ptyHost.setPtyController({
      write: (_i: string, d: string) => {
        if (sender !== mine) return false
        wire.push(`  main answers ${JSON.stringify(d)}`)
        replies(d, seen)
        return true
      },
      kill: () => true,
      hasRendererSerializer: () => false,
      canProvideAuthoritativeBufferSnapshot: () => true,
      serializeProviderBuffer: serializeProviderBufferFromRuntimeController,
      getForegroundProcess: async () => null,
      getSize: () => ({ cols: 200, rows: 24 })
    } as any)
    const main = createPtyIpcSession({
      mainWindow: win,
      runtime,
      getSettings: () => settings
    } as any)
    wirePtyIpcSession(main)
    installPtyResizeVisibilityIpc(main)
    installPtySnapshotIpcHandlers({ runtime, pendingData: main.pendingData })
    bindProviderListeners(main)
    if (feat.two) runtime.parts.views.registerRemoteTerminalViewSubscriber(id)
    if (resumed) {
      const image = await daemonImage(all.slice(0, fed))
      const { data, pendingEscapeTailAnsi } = image
      provider.told.event({
        id,
        kind: 'attachScreen',
        screen: { data, pendingEscapeTailAnsi, cols: 200, rows: 24, connection: 1 }
      })
      runtime.parts.screens.synchronizePtyOutputSequenceFromProvider(
        id,
        { value: image.seq, generation: 'continued', connection: 1 },
        0
      )
      ptySizes.set(id, { cols: 200, rows: 24 })
    }
  }
  await host(false)
  let blocked = 0
  const pump = (app: number, main: number) => {
    while (main-- > 0 && toMain.length) toMain.shift()![0]()
    if (blocked > 0) {
      blocked--
      return
    }
    while (app-- > 0 && toApp.length) {
      const [channel, payload] = toApp.shift()!
      if (channel === '') {
        payload[0]()
        continue
      }
      wire.push(`${channel} ${JSON.stringify(payload)}`)
      if (channel === 'pty:modelRestoreNeeded')
        note(`marker ${payload.reason}${payload.hiddenTail ? ' with tail' : ''}`)
      for (const f of heard[channel] ?? []) f(payload)
    }
  }
  const tick = async (ms: number) => {
    while (ms-- > 0) {
      await sleep(1)
      pump(plan(3) ? 99 : plan(3), plan(4) ? 99 : 0)
    }
  }
  /** The channel is replaced: whatever was under way is gone, both sides start their books again. */
  const replaceChannel = () => {
    toApp.splice(0).forEach(([c, p]) => c === '' && p[1]())
    toMain.splice(0).forEach(([, lost]) => lost?.())
    ;(globalThis as any).window.api.pty.rendererDispatcherReady()
    for (const f of heard['reset'] ?? []) f()
  }

  const xwrite = terminal.write.bind(terminal)
  let held: any[] | null = null
  ;(terminal as any).write = (d: any, c: any) => {
    if (process.env.XW?.includes('1'))
      wire.push(`XW ${JSON.stringify(typeof d === 'string' ? d : [...d])}`)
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
    replies(d, seen)
    return true
  }
  watch(terminal, seen, () => {
    const g = replayGuard as any,
      r = session.deps.replayingPanesRef
    return g.isPaneParsingReplay ? g.isPaneParsingReplay(r, session.pane) : g.isPaneReplaying(r, 1)
  })
  const write = session.writePtyOutputToXterm
  session.writePtyOutputToXterm = (d: string, ...r: any[]) => {
    wire.push(`  write ${JSON.stringify(d)}`)
    return write(d, ...r)
  }
  const replay = session.writeReplayData
  session.writeReplayData = (d: string, ...r: any[]) => {
    wire.push(`  replay ${JSON.stringify(d.slice(-60))}`)
    return replay(d, ...r)
  }
  const p = createPtyOutputProcessor({} as any)
  session.transport.resetCrossChunkParserState = p.resetAgentStatusCarry
  Object.assign(session, {
    syncHiddenRendererPtyDelivery: syncReal,
    hiddenDeliveryGateActive: true,
    isHiddenDeliveryGateManagedPty: (i: any) => Boolean(i),
    hiddenDeliverySyncedPtyId: null,
    releaseHiddenDeliveryClaim: null,
    modelRestoreSubscribedPtyId: null,
    unregisterModelRestoreNeeded: null,
    remoteOutputFactConsumerPtyId: null,
    legacyRelayBridgePtyId: null
  })
  session.agentCompletionCoordinator.observeHiddenOutputActivity = () => {}
  const cb: any = {
    onData: (d: string, m: any) => session.dataCallback(d, m),
    onReplayData: (d: string, m: any) => session.replayDataCallback(d, m)
  }
  let ended = false
  const ipc = createIpcPtySessionHandlers({
    outputProcessor: p,
    getPtyId: () => live.id,
    getCallbacks: () => cb,
    markExited: () => {
      live.id = null
    },
    // The steps of the pane's own exit that touch output.
    onPtyExit: (i: string) => {
      note('EXIT')
      ended = true
      session.writeHeldOutputOfEndedPty?.(i)
      session.rendererSequence.resetForPtyExit(i)
      session.handledExitPtyId = i
      session.releaseHiddenRendererPtyDelivery()
    }
  })
  reattachPtyDispatcherPushListeners()
  ipc.registerData(id)
  ipc.registerExit(id)
  post('pty:resize', { id, cols: 200, rows: 24 })
  setRendererPtyVisibilityClaim(session.transport, id, true)
  session.syncHiddenRendererPtyDelivery()
  if (plan(2)) post('pty:setActiveRendererPty', { id, active: true })
  pump(99, 99)
  const visible = session.deps.isVisibleRef
  const flip = () => {
    visible.current = !visible.current
    wire.push(`VISIBLE ${visible.current}`)
    if (live.id === null) return
    setRendererPtyVisibilityClaim(session.transport, id, visible.current)
    session.syncHiddenRendererPtyDelivery()
    if (visible.current) requestTerminalBacklogRecovery(terminal as any)
  }
  const print = (data: string) => {
    provider.told.data({ id, data })
  }
  const lossy = plan(4) === 0,
    ports = plan(4) === 0,
    repaints = plan(3) === 0,
    slow = plan(3) === 0,
    dies = plan(6) === 0,
    restartAt = dies ? 7 + plan(all.length - 7) : -1
  print(all.slice(0, 7))
  fed = 7
  await tick(3)
  while (fed < all.length) {
    let end = Math.min(all.length, fed + 1 + plan(plan(3) ? (feat.long ? 900 : 60) : 8))
    if (plan(2)) {
      ANY_QUERY.lastIndex = fed
      const q = ANY_QUERY.exec(all)
      if (q && q.index < fed + 150)
        end = Math.min(all.length, Math.max(fed + 1, q.index + plan(q[0].length + 1)))
    }
    if (/[\ud800-\udbff]/.test(all[end - 1]!)) end += 1
    const part = all.slice(fed, end)
    const gap = lossy && plan(12) === 0
    if (dies && fed < restartAt && end >= restartAt) {
      note('SERVER RESTARTS')
      sender = null
      away = true
      toMain.splice(0).forEach(([, lost]) => lost?.())
    }
    fed = end
    if (!away) {
      if (gap) {
        note('DAEMON DROPS OUTPUT')
        provider.told.event({
          id,
          kind: 'dataGap',
          droppedChars: part.length,
          sequenceChars: part.length
        })
        const queries = salvageDroppedDaemonStreamQueries(part)
        if (queries) print2(queries)
      } else print(part)
    } else if (plan(3) === 0) {
      await host(true)
      away = false
      replaceChannel()
    }
    if (lossy && plan(14) === 0 && fed < all.length / 2) failNext = true
    if (ports && !away && plan(16) === 0) {
      note('CHANNEL REPLACED')
      replaceChannel()
    }
    if (repaints && plan(10) === 0) session.markHiddenOutputRestoreNeeded()
    if (slow && plan(14) === 0) blocked = 20 + plan(900)
    if (feat.hide && plan(6) === 0) flip()
    if (feat.stall && plan(12) === 0) stall(900)
    if (feat.stall && plan(6) === 0) await tick(150)
    if (plan(3)) await tick(plan(4))
    else pump(plan(2), plan(2) ? 99 : 0)
  }
  function print2(data: string) {
    provider.told.data({ id, data, sequenceChars: 0 })
  }
  if (away) {
    await host(true)
    away = false
    replaceChannel()
  }
  failNext = false
  const lateShow = plan(4) === 0
  if (!visible.current && !(feat.exit && !process.env.NOEXIT && lateShow)) flip()
  if (feat.exit && !process.env.NOEXIT) {
    await tick(plan(12))
    if (!visible.current) note('EXIT WHILE HIDDEN')
    provider.told.exit({ id, code: 0 })
    await tick(plan(20))
    if (!visible.current) flip()
  }
  await tick(3000)
  pump(9999, 9999)
  await tick(1200)
  await new Promise<void>((r) => terminal.write('', r))
  await tick(50)
  if (feat.exit && !process.env.NOEXIT && !ended) states['EXIT NOT SEEN'] = 1
  const got = {
    states,
    twice: [],
    halves: [],
    skips: [],
    mutes,
    seen,
    screen: cells(terminal),
    wire
  }
  session.restoreFlood.reset()
  if (!ended) session.releaseHiddenRendererPtyDelivery()
  releaseRendererPtyVisibilityClaim(session.transport)
  ipc.unregisterAll(id)
  ptyOwnership.delete(id)
  sender = null
  session.disposed = true
  terminal.dispose()
  return got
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
async function run(all: string, from: number) {
  const wire: string[] = []
  ;(globalThis as any).__wire = wire
  const seen: string[] = []
  const { session, terminal, live } = pane()
  const xwrite = terminal.write.bind(terminal)
  let held: any[] | null = null
  ;(terminal as any).write = (d: any, c: any) => {
    if (process.env.XW?.includes('1'))
      wire.push(`XW ${JSON.stringify(typeof d === 'string' ? d : [...d])}`)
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
    replies(d, seen)
    return true
  }
  terminal.resize(200, 24)
  watch(terminal, seen, () => {
    const g = replayGuard as any,
      r = session.deps.replayingPanesRef
    return g.isPaneParsingReplay ? g.isPaneParsingReplay(r, session.pane) : g.isPaneReplaying(r, 1)
  })
  let silent = false
  let lastOwed = -1
  let runtime: any = null
  const start1 = () => {
    runtime = new OrcaRuntimeService(partialRuntimeStore({ getSettings: () => ({}) }))
    runtime.parts.ptyHost.setPtyController({
      write: (_i: string, d: string) => {
        replies(d, seen)
        return true
      },
      kill: () => true,
      getForegroundProcess: async () => null,
      getSize: () => ({ cols: 200, rows: 24 })
    } as any)
  }
  start1()
  markHiddenRendererPty('t1')
  let pausing: any[] = [],
    hostAsked: any = null
  const hostAnswered: { seq: number; data: string; skipped: boolean; again: boolean }[] = []
  const batches: [string, any[]][] = []
  const skips: string[] = []
  const hook = () => {
    {
      const v0 = runtime.parts.views,
        f = v0.answerYieldedTerminalQueries.bind(v0)
      v0.answerYieldedTerminalQueries = (id: string, d: string) => {
        let rest = d
        hostAsked = []
        for (const q of pausing)
          if (rest.startsWith(q.data)) {
            rest = rest.slice(q.data.length)
            const e = { ...q, skipped: false, again: false }
            hostAnswered.push(e)
            hostAsked.push(e)
          }
        batches.push([d, hostAsked])
        return f(id, d)
      }
    }
    {
      const live = runtime.parts.screens.headlessLiveOutput,
        real = live.answerYieldedQueries.bind(live)
      live.answerYieldedQueries = (id: string, data: string) => {
        const st = live.models.live.get(id)
        if (st)
          st.writeChain = st.writeChain.then(() => {
            if (st.emulator.partialEscapeTailAnsi !== '') {
              replies2(data, skips)
              for (const [d, b] of batches) if (d === data) for (const e of b) e.skipped = true
              wire.push(`  HOST SKIPS ${JSON.stringify(data)}`)
            }
          })
        real(id, data)
      }
    }
  }
  hook()
  // A pause can end between the two halves of a query: the host's model has one, the pane the other, and main's rule lets neither answer.
  const halves: string[] = []
  let lastSeq = 7,
    imageSeq = 0,
    wasPaused = false
  const half = (m: any) => {
    if (m?.seq === undefined) return
    const startSeq = m.seq - (m.rawLength ?? 0)
    if (wasPaused && startSeq > lastSeq && imageSeq < startSeq)
      for (const [kind, , query] of KINDS)
        for (const q of all.matchAll(query))
          if (q.index < startSeq && startSeq < q.index + q[0].length) {
            halves.push(kind)
            wire.push(`  HALF ${kind} at ${startSeq}`)
          }
    if (startSeq > lastSeq) wasPaused = false
    lastSeq = Math.max(lastSeq, m.seq)
  }
  const p = processorOf(seen)
  const cb: any = {
    onData: (d: string, m: any) => {
      half(m)
      if (m?.seq !== undefined)
        for (const e of hostAnswered)
          if (m.seq - (m.rawLength ?? 0) < e.seq && e.seq <= m.seq) e.again = true
      wire.push(`LIVE ${JSON.stringify(d)} ${JSON.stringify(m)}`)
      session.dataCallback(d, m)
    },
    onReplayData: (d: string, m: any) => {
      imageSeq = Math.max(imageSeq, m?.snapshotSeq ?? 0)
      wire.push(`PUSHED ${JSON.stringify(m)}`)
      session.replayDataCallback(d, m)
    }
  }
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
  {
    const f = session.dataCallback
    session.dataCallback = (d: string, m: any, g: any) => {
      const h = session.hiddenRestore
      const drops =
        d &&
        !session.reattachDeferral.active &&
        !session.deps.isVisibleRef.current &&
        (globalThis as any).__gfx &&
        !h.needed &&
        !h.inFlight
      f(d, m, g)
      if (drops && !h.needed && !h.inFlight) {
        silent = true
        wire.push('SILENT DROP')
      }
    }
  }
  {
    const f = session.markHiddenOutputRestoreAfterGap
    session.markHiddenOutputRestoreAfterGap = (...r: any[]) => {
      const h = session.hiddenRestore
      const fresh =
        r.length === 2 &&
        !session.deps.isVisibleRef.current &&
        (globalThis as any).__gfx &&
        !h.needed &&
        !h.inFlight
      const asksBefore = h.snapshotRequest
      const v = f(...r)
      if (fresh) {
        note2('RESTORE OWED')
        if (h.inFlight || h.snapshotRequest !== asksBefore) note2('RESTORE ASKED WHILE HIDDEN')
        if (live.id === null && h.needed) note2('RESTORE OWED AFTER EXIT')
        if (session.disposed && h.needed) note2('RESTORE OWED WHEN CLOSED')
        if (lastOwed === h.snapshotRequest) note2('RESTORE OWED TWICE FOR ONE ASK')
        lastOwed = h.snapshotRequest
      }
      return v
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
        if (d || m?.pendingEscapeTailAnsi) {
          hadContent ||= restoredSnapshotPaintsPrintableContent({ data: d })
          p.processData(d, cb, snapshotReplayOptions(m))
        }
      },
      // The app's transport, on a stream after the first.
      onSubscribed: () => {
        if (!links) return
        const hidden = feat.pause === true && !session.deps.isVisibleRef.current
        wire.push(`SUBSCRIBED AGAIN hidden ${hidden}, picture ${hadContent}`)
        if (feat.pause)
          session.handleRemoteOutputPauseChanged(
            hidden,
            rx.setOutputPaused(rs, hidden),
            feat.notice
          )
        if (!hadContent) session.markHiddenOutputRestoreNeeded()
      },
      onOutputSkipped: () => (p as any).noteSkippedOutput?.(),
      onPausedOutputDropped: () => {
        wasPaused = true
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
      const owed =
        opcode === 16
          ? s.yieldedQueries
              .filter((q: any) => !q.stateful && !q.shared)
              .map((q: any) => ({ seq: q.seq, data: q.data }))
          : []
      hostAsked = null
      if (opcode === 16) queueMicrotask(() => {})
      pausing = owed
      void state.handleSlotFrame(s, { streamId: 1, opcode, seq: 0, payload })
      return true
    },
    isRegisteredStream: () => true
  })
  let gone = false
  const states: Record<string, number> = {}
  const note2 = (w: string) => {
    states[w] = (states[w] ?? 0) + 1
  }
  const note = (w: string) => {
    const k = `${w}: ${s.ackRecoverySnapshotInFlight ? 'P ' : ''}${s.buffering ? 'U/T ' : ''}${s.owesImage ? 'debt ' : ''}${s.ackPendingOutputOverflowed ? 'owed ' : ''}${s.ackPendingOutput.length ? (s.ackPendingOutput.some((f: any) => f.isStandIn) ? 'signals ' : 'queued ') : ''}`
    states[k] = (states[k] ?? 0) + 1
  }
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
  {
    const h = rx.handleSnapshotOrErrorFrame
    rx.handleSnapshotOrErrorFrame = function (f: any, st: any) {
      const ask = st.pendingSnapshotRequest
      const id = st.snapshotInfo?.requestId
      h.call(this, f, st)
      if (ask && !st.pendingSnapshotRequest && id === undefined) {
        note2('MISTAKEN ANSWER')
        wire.push('MISTAKEN ANSWER')
      }
    }
  }
  const net = (n = queue.length) => {
    while (n-- > 0 && queue.length) rx.handleBinary(queue.shift()!)
  }
  installMultiplexFrameDelivery(state)
  installMultiplexFlowControl(state)
  installMultiplexCleanup(state)
  installMultiplexSlotFrames(state)
  let fed = from,
    away = false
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
      ...(feat.notice ? { outputPauseDropNotice: 1 } : {}),
      inputAck: 1,
      ...(process.env.OLDAPP ? {} : { coveredOutput: 1 })
    }
  }
  let s: any = await initializeMultiplexStream(state, request, 't1', () => {})
  let down = false,
    links = 0,
    hadContent = false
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
    let at =
      rnd(12) === 0 ? fed : Math.max(last, Math.min(all.length, fed + (rnd(2) ? 0 : rnd(60))))
    if (/[\ud800-\udbff]/.test(all[at - 1] ?? '')) at += 1
    last = Math.max(last, at)
    wire.push(`IMAGE TAKEN at ${at}, fed ${fed}`)
    const point = (w: string) => {
      if (weighted && !feat.local && fed < all.length && rnd(4) === 0) {
        states[w] = (states[w] ?? 0) + 1
        flip()
      }
    }
    const i = daemonImage(all.slice(0, at))
    point('asked')
    if (rnd(2)) {
      await sleep(rnd(4))
      point('preparing')
    }
    const done = await i
    point('ready')
    return done
  }
  const bindHost = () => {
    if (feat.two) runtime.parts.views.registerRemoteTerminalViewSubscriber('t1')
    vi.spyOn(runtime.parts.queries, 'readTerminal').mockResolvedValue({ tail: [] } as any)
    vi.spyOn(runtime.parts.records, 'resolveLiveLeafForHandle').mockReturnValue({
      ptyId: 't1'
    } as any)
    vi.spyOn(runtime.parts.screens, 'serializeTerminalBuffer').mockImplementation(take as any)
    vi.spyOn(runtime.parts.screens, 'serializeAuthoritativeTerminalBuffer').mockImplementation(
      take as any
    )
  }
  bindHost()
  session.transport.serializeBufferOutcome = () =>
    new Promise((resolve, reject) => {
      if (down) {
        resolve({
          availability: { kind: 'retry-worthy', cause: 'stream-detached' },
          snapshot: null
        })
        return
      }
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
          imageSeq = Math.max(imageSeq, v.snapshot?.seq ?? 0)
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
    let end = cutAt(
      all,
      fed,
      Math.min(all.length, fed + 1 + rnd(rnd(3) ? (feat.long ? 900 : 60) : 8))
    )
    if (/[\ud800-\udbff]/.test(all[end - 1]!)) end += 1
    const part = all.slice(fed, end)
    fed = end
    if (!away) print(part)
  }
  const first = publishMultiplexInitialSnapshot(state, request, s)
  if (feat.early)
    for (let i = rnd(8); i > 0; i--) {
      step()
      if (rnd(2)) await sleep(1)
    }
  await first
  net()
  rnd(3)
  s.ackWindowBytes = 1 << 20
  const ack = () =>
    state.handleSlotFrame(s, {
      streamId: 1,
      opcode: TerminalStreamOpcode.Ack,
      seq: 0,
      payload: encodeTerminalStreamJson({ bytes: s.ackInFlightBytes })
    })
  function shown(on: boolean) {
    ;(globalThis as any).__gfx = feat.gfx === true && !on
    if (feat.pause && !feat.local && rs.outputPaused === on) {
      if (!feat.notice) rs.supportsPausedOutputDropNotice = false
      session.handleRemoteOutputPauseChanged(!on, rx.setOutputPaused(rs, !on), feat.notice)
    }
  }
  function hide() {
    if (!feat.hide || (weighted && !feat.local && s.buffering ? rnd(2) : rnd(5))) return
    flip()
  }
  function flip() {
    const v = session.deps.isVisibleRef
    if (gone) return
    note(v.current ? 'start' : 'end')
    v.current = !v.current
    wire.push(`VISIBLE ${v.current}`)
    shown(v.current)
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
  /** The link breaks and a new stream begins; with `restart` the host is a new process and the shell lived on. */
  const relink = async (restart: boolean) => {
    wire.push(restart ? 'HOST RESTARTS' : 'LINK LOST')
    note2(restart ? 'HOST RESTARTED' : 'LINK LOST')
    down = true
    if (rnd(2)) net(rnd(4))
    queue.length = 0
    state.detachStream(1, null)
    queue.length = 0
    disposeRemoteTerminalStreamState(rs, 'closed')
    if (rnd(3) === 0) flip()
    away = restart
    for (let i = rnd(5); i > 0 && fed < all.length; i--) {
      step()
      if (rnd(2)) await sleep(rnd(rnd(6) ? 20 : 900))
    }
    if (rnd(3) === 0) flip()
    if (restart) {
      start1()
      hook()
      bindHost()
      state.runtime = runtime
      const image = await daemonImage(all.slice(0, fed))
      const { data, pendingEscapeTailAnsi } = image
      runtime.parts.screens.seedHeadlessTerminal('t1', {
        data,
        pendingEscapeTailAnsi,
        cols: 200,
        rows: 24,
        connection: 1
      })
      runtime.parts.screens.synchronizePtyOutputSequenceFromProvider(
        't1',
        { value: fed, generation: 'continued', connection: 1 },
        0
      )
      away = false
      await sleep(1)
    }
    links++
    hadContent = false
    state.ackTotalInFlightBytes = 0
    state.ackTotalHoldbackBytes = 0
    Object.assign(rs, {
      outputPaused: false,
      pendingAckBytes: 0,
      heldAckBytes: 0,
      snapshotChunks: [],
      snapshotBytes: 0,
      snapshotOverflowed: false,
      snapshotTarget: 'initial',
      snapshotInfo: null,
      initialSnapshotReceived: false,
      supportsPausedOutputDropNotice: true,
      pendingSnapshotRequest: null,
      expectedSeq: undefined,
      recoverySnapshotSeq: undefined,
      resyncInFlight: false,
      resyncPendingSend: false,
      resyncAttempts: 0,
      resyncTimer: null
    })
    down = false
    s = await initializeMultiplexStream(state, request, 't1', () => {})
    s.ackWindowBytes = 1 << 20
    const again = publishMultiplexInitialSnapshot(state, request, s)
    for (let i = rnd(4); i > 0 && fed < all.length; i--) {
      step()
      if (rnd(2)) await sleep(1)
    }
    await again
    s.ackWindowBytes = 1 << 20
    if (rnd(2)) net(rnd(5))
  }
  const leaks: string[] = []
  const ends = weighted && feat.exit ? ['leaves', 'exits', ''][rnd(3)]! : ''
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
    if (links < 3 && rnd(20) === 0) await relink(rnd(3) === 0)
    if (
      ends &&
      fed > all.length / 2 &&
      (s.buffering ||
        s.ackRecoverySnapshotInFlight ||
        s.owesImage ||
        s.outputPaused ||
        s.ackPendingOutput.length) &&
      rnd(3) === 0
    ) {
      note(ends)
      gone = true
      const sent = () => queue.length
      if (ends === 'leaves') net()
      wire.push(`GONE ${ends}`)
      state.detachStream(1, ends === 'exits' ? 'exited' : null)
      const at = sent()
      if (ends === 'leaves') {
        for (let i = 0; i < 3; i++) {
          step()
          await sleep(2)
        }
        await sleep(6000)
        if (sent() !== at) leaks.push('sent after leaving')
      } else
        for (let i = 0; i < 400 && state.streams.size; i++) {
          ack()
          net()
          await sleep(20)
        }
      if (state.streams.size) leaks.push('still attached')
      if (state.ackTotalInFlightBytes || state.ackTotalHoldbackBytes) leaks.push('credit kept')
      if (s.recoveryRepeatTimer?.hasRef?.() !== undefined && state.streams.size) leaks.push('timer')
      net()
      break
    }
  }
  if (gone) {
    await sleep(3000)
    p.flushPendingSideEffects()
    await new Promise<void>((r) => terminal.write('', r))
    const got = {
      gone: true,
      leaks,
      states,
      twice: hostAnswered
        .filter((e) => e.again && !e.skipped && !/1[46]t/.test(e.data))
        .map((e) => e.data),
      halves,
      skips,
      mutes,
      seen,
      screen: cells(terminal),
      wire
    }
    session.restoreFlood.reset()
    session.disposed = true
    terminal.dispose()
    return got
  }
  {
    const was = session.deps.isVisibleRef.current
    session.deps.isVisibleRef.current = true
    shown(true)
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
  if (silent) note2('SILENT DROP')
  const got = {
    states,
    twice: hostAnswered
      .filter((e) => e.again && !e.skipped && !/1[46]t/.test(e.data))
      .map((e) => e.data),
    halves,
    skips,
    mutes,
    seen,
    screen: cells(terminal),
    wire
  }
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
      feat[f] = rnd(f === 'local' ? 5 : f === 'hide' ? 2 : 3) === 0
    for (const f of ['codex', 'gfx', 'pause', 'two', 'gate', 'sentinel']) feat[f] = rnd(4) === 0
    weighted = n % 4 !== 0
    feat.local = process.env.ONLY ? process.env.ONLY === 'local' : n % 2 === 0
    if (weighted) {
      feat.hide = feat.pause = true
    }
    if (feat.local) feat.pause = false
    else feat.gate = feat.sentinel = false
    if (!feat.hide) feat.codex = feat.gfx = feat.pause = feat.gate = false
    if (feat.codex) feat.gfx = false
    ;(globalThis as any).__gfx = false
    feat.notice = feat.pause === true && (!process.env.NONOTICE || n % 2 === 0)
    const on = Object.keys(feat)
      .filter((f) => feat[f])
      .join('+')
    const asked = new Set<string>()
    const once = (t: string) =>
      !process.env.XW?.startsWith('once')
        ? t
        : t.replace(ANY_QUERY, (q) => {
            const k = KINDS.find(([, , query]) => new RegExp(query.source).test(q))![0]
            if (asked.has(k)) return ''
            asked.add(k)
            return q
          })
    const all = `start\r\n${once(program())}`
    vi.useFakeTimers({ now: 1e12 })
    const settle = async (work: Promise<any>) => {
      let done = false
      const w = work.finally(() => {
        done = true
      })
      w.catch(() => {})
      for (let i = 0; !done && i < 200000; i++) await vi.advanceTimersByTimeAsync(1)
      if (!done) throw new Error('STUCK')
      return await w
    }
    let g: any
    try {
      g = await settle(feat.local ? runReal(all, n) : run(all, 7))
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
    watch(t, seen, undefined, false)
    for (const [kind, , query] of KINDS)
      for (const _ of all.slice(7).match(query) ?? []) seen.push(kind)
    const p = processorOf(seen)
    p.processData(all.slice(7), { onData: () => {} } as any, {})
    await sleep(0)
    p.flushPendingSideEffects()
    await new Promise<void>((r) => t.write(all.replace(/\x1b\]9999;[^\x07]*\x07/g, ''), r))
    if (process.env.RAWLOG)
      appendFileSync(
        process.env.RAWLOG,
        JSON.stringify({
          seed: n,
          asked: KINDS.map(([k, , query]) => [k, (all.slice(7).match(query) ?? []).length]).filter(
            ([, c]) => c
          ),
          answers: g.seen.filter((x: string) => KINDS.some(([k]) => k === x)),
          trace: (g.twice ?? []).map(
            (q: string) => KINDS.find(([, , query]) => new RegExp(query.source).test(q))?.[0]
          ),
          gone: !!g.gone
        }) + '\n'
      )
    const norm = (l: string[]) =>
      [...l.filter((x) => x !== 'bell'), ...(l.includes('bell') ? ['bell'] : [])].sort()
    // The desktop itself sends a local pane's titles, bells and agent states.
    const own = (l: string[]) => (feat.local ? l.filter((x) => !/^(title|status|bell)/.test(x)) : l)
    const a = norm(own(g.seen)),
      b = norm(own(seen))
    const kinds: string[] = []
    const count = (l: string[], x: string) => l.filter((y) => y === x).length
    for (const x of new Set([...a, ...b])) {
      const d = count(a, x) - count(b, x)
      const k = x.split(':')[0]
      if (d)
        kinds.push(
          `${d < 0 ? (count(g.mutes, k!) >= -d ? 'muted' : count(g.skips, k!) >= -d ? 'skipped' : count(g.skips, k!) + count(g.halves ?? [], k!) >= -d ? 'halved' : 'lost') : 'extra'} ${k}`
        )
    }
    {
      const osc = (l: string[]) => l.filter((x) => x.startsWith('osc'))
      const w = osc(seen)
      const at = osc(g.seen)
        .map((x) => w.indexOf(x))
        .filter((i) => i >= 0)
      if (at.some((x, i) => i > 0 && x < at[i - 1]!)) kinds.push('ORDER')
    }
    for (const q of g.twice ?? [])
      kinds.push(`twice ${KINDS.find(([, , query]) => new RegExp(query.source).test(q))?.[0]}`)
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
    for (const [k, v] of Object.entries((g as any).states ?? {}))
      sum[`state ${k}`] = (sum[`state ${k}`] ?? 0) + (v as number)
    if ((g as any).gone) {
      const keep = kinds.filter((k) => /^(twice|extra (osc|bell|title|status))/.test(k))
      kinds.length = 0
      kinds.push(...keep, ...(g as any).leaks.map((l: string) => `LEAK ${l}`))
      sum.gone = (sum.gone ?? 0) + 1
    }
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
