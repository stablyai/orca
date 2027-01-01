/** Verify emulator reply parity, per-chunk ownership, replay silence and capture races. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PtyStartupIngress } from '#shared/terminal/pty/ingress/pty-startup-ingress'
import { deliverTerminalAgentLaunchPrompt } from '../../rpc/methods/agent-launch/agent-launch-terminal-prompt'
import { OrcaRuntimeService } from '../../orca-runtime'
import {
  _resetHiddenRendererPtyDeliveryGateForTest,
  markHiddenRendererPty
} from '../../../pty/delivery/pty-hidden-delivery-gate'
import { _resetTerminalModelQueryAuthorityForTest } from './terminal-model-query-authority'
import {
  _resetTerminalViewAttributesForTest,
  setTerminalViewAttributes
} from '../view/terminal-view-attribute-store'
import type {
  TerminalViewAttributes,
  TerminalViewRgb
} from '#shared/terminal/protocol/queries/terminal-view-attributes'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import type { TerminalInputKind } from '#shared/terminal/input/terminal-input-kind'
import { IdlePaneSweep } from '../wait/idle-pane-sweep'
import { readLaunchedAgentForeground, type ExactAgentName } from '../wait/launched-agent-foreground'
import * as windowsProcessTable from '../../../windows/windows-process-table'
import * as windowsConsole from '../../../providers/foreground/windows/console-attached-processes'

const QUERY_BATCH = '\x1b[c\x1b]11;?\x07\x1b[?996n'

const settingsState = {
  terminalMainSideEffectAuthority: true as boolean,
  terminalHiddenDeliveryGate: true as boolean,
  terminalModelQueryAuthority: true as boolean
}

const store = partialRuntimeStore({
  getRepo: () => undefined,
  getRepos: () => [],
  addRepo: () => {},
  updateRepo: () => undefined as never,
  getAllWorktreeMeta: () => ({}),
  getWorktreeMeta: () => undefined,
  setWorktreeMeta: () => undefined as never,
  setWorktreeMetaBatch: () => [],
  removeWorktreeMeta: () => {},
  getRetiredWorktreeNameRegistry: () => ({ exhaustedTiers: 0, names: [] }),
  addRetiredWorktreeName: () => {},
  mergeRetiredWorktreeNames: () => false,
  getGitHubCache: () => ({ pr: {}, issue: {} }) as never,
  getSettings: () => ({
    workspaceDir: '/tmp/workspaces',
    nestWorkspaces: false,
    refreshLocalBaseRefOnWorktreeCreate: false,
    branchPrefix: 'none',
    branchPrefixCustom: '',
    terminalMainSideEffectAuthority: settingsState.terminalMainSideEffectAuthority,
    terminalHiddenDeliveryGate: settingsState.terminalHiddenDeliveryGate,
    terminalModelQueryAuthority: settingsState.terminalModelQueryAuthority
  })
})

type RendererBufferStub = { data: string; cols: number; rows: number }

function createResponderRuntime(opts: { rendererBuffer?: RendererBufferStub } = {}) {
  const runtime = new OrcaRuntimeService(store)
  const replies: { ptyId: string; data: string }[] = []
  const inputKinds: TerminalInputKind[] = []
  runtime.parts.ptyHost.setPtyController({
    write: (ptyId, data, inputKind) => {
      replies.push({ ptyId, data })
      inputKinds.push(inputKind)
      return true
    },
    kill: () => true,
    getForegroundProcess: async () => null,
    getSize: () => ({ cols: 80, rows: 24 }),
    resize: () => true,
    ...(opts.rendererBuffer
      ? {
          hasRendererSerializer: () => true,
          serializeBuffer: async () => opts.rendererBuffer ?? null
        }
      : {})
  })
  return { runtime, replies, inputKinds }
}

/** Awaits the per-PTY emulator writeChain so queued chunk links (and the
 *  replies they forward) have settled. */
async function settle(runtime: OrcaRuntimeService, ptyId: string): Promise<void> {
  await runtime.parts.screens.serializeMainTerminalBuffer(ptyId)
}

/** Renderer-pushed attribute snapshot with distinct, pinned slot values so
 *  reply fixtures cannot pass by coincidence. */
function viewAttributes(overrides: Partial<TerminalViewAttributes> = {}): TerminalViewAttributes {
  const ansi = Array.from(
    { length: 256 },
    (_, i) => [i, (i * 2) % 256, (i * 3) % 256] as TerminalViewRgb
  )
  ansi[1] = [0xcc, 0x00, 0x00]
  return {
    foreground: [0xd0, 0xd0, 0xd0],
    background: [0x1e, 0x1e, 0x2e],
    cursor: [0xff, 0x99, 0x00],
    ansi,
    colorSchemeMode: 'dark',
    cursorStyle: 'bar',
    cursorBlink: true,
    ...overrides
  }
}

afterEach(() => {
  _resetHiddenRendererPtyDeliveryGateForTest()
  _resetTerminalModelQueryAuthorityForTest()
  _resetTerminalViewAttributesForTest()
  settingsState.terminalMainSideEffectAuthority = true
  settingsState.terminalHiddenDeliveryGate = true
  settingsState.terminalModelQueryAuthority = true
})

describe('reply ownership matrix', () => {
  it('yields until every remote view subscriber releases, including repeated release', async () => {
    const { runtime, replies } = createResponderRuntime()
    setTerminalViewAttributes(viewAttributes())
    markHiddenRendererPty('pty-r')
    const releaseA = runtime.parts.views.registerRemoteTerminalViewSubscriber('pty-r')
    const releaseB = runtime.parts.views.registerRemoteTerminalViewSubscriber('pty-r')
    expect(runtime.parts.views.hasRemoteTerminalViewSubscriber('pty-r')).toBe(true)

    runtime.parts.ingestion.onPtyData('pty-r', QUERY_BATCH, Date.now())
    await settle(runtime, 'pty-r')
    expect(replies).toEqual([])

    releaseA()
    releaseA()
    expect(runtime.parts.views.hasRemoteTerminalViewSubscriber('pty-r')).toBe(true)
    runtime.parts.ingestion.onPtyData('pty-r', QUERY_BATCH, Date.now())
    await settle(runtime, 'pty-r')
    expect(replies).toEqual([])

    releaseB()
    expect(runtime.parts.views.hasRemoteTerminalViewSubscriber('pty-r')).toBe(false)
    runtime.parts.ingestion.onPtyData('pty-r', QUERY_BATCH, Date.now())
    await settle(runtime, 'pty-r')
    expect(replies.map((reply) => reply.data)).toEqual([
      '\x1b[?1;2c',
      '\x1b]11;rgb:1e1e/1e1e/2e2e\x1b\\',
      '\x1b[?997;1n'
    ])
  })
})

describe('main-side replay guard', () => {
  it('never answers queries embedded in a seeded snapshot, then answers live bytes', async () => {
    const { runtime, replies } = createResponderRuntime()
    setTerminalViewAttributes(viewAttributes())
    markHiddenRendererPty('pty-seed')

    runtime.parts.screens.seedHeadlessTerminal('pty-seed', `restored prompt${QUERY_BATCH}`)
    await settle(runtime, 'pty-seed')
    expect(replies).toEqual([])

    runtime.parts.ingestion.onPtyData('pty-seed', QUERY_BATCH, Date.now())
    await settle(runtime, 'pty-seed')
    expect(replies.map((reply) => reply.data)).toEqual([
      '\x1b[?1;2c',
      '\x1b]11;rgb:1e1e/1e1e/2e2e\x1b\\',
      '\x1b[?997;1n'
    ])
  })
})

describe('kitty flag re-seed parity', () => {
  it('answers ?u with the persisted snapshot flags after a re-seed, silently applied', async () => {
    const { runtime, replies } = createResponderRuntime()
    markHiddenRendererPty('pty-kitty')

    // Warm-reattach kitty flags seed state and must emit no replies.
    runtime.parts.screens.seedHeadlessTerminal('pty-kitty', 'restored prompt', undefined, {
      kittyKeyboardFlags: 5
    })
    await settle(runtime, 'pty-kitty')
    expect(replies).toEqual([])

    runtime.parts.ingestion.onPtyData('pty-kitty', '\x1b[?u', Date.now())
    await settle(runtime, 'pty-kitty')
    expect(replies.map((reply) => reply.data)).toEqual(['\x1b[?5u'])
  })
})

describe('stale writeChain links after dispose', () => {
  const DA1 = '\x1b[c'

  it('never injects a stale reply into a successor PTY reusing the session id', async () => {
    const { runtime, replies } = createResponderRuntime()
    markHiddenRendererPty('pty-reuse')

    // Daemon respawns reuse session ids: dispose with the flagged link still
    // queued, then re-create the same id before the link runs.
    runtime.parts.ingestion.onPtyData('pty-reuse', DA1, Date.now())
    runtime.parts.exits.onPtyExit('pty-reuse', 0)
    runtime.parts.ingestion.onPtyData('pty-reuse', 'fresh shell banner', Date.now())
    await settle(runtime, 'pty-reuse')

    expect(replies).toEqual([])
  })
})

describe('per-PTY OSC color SET layering', () => {
  it('layers an OSC 4 SET over the pushed base, isolated per PTY', async () => {
    const { runtime, replies } = createResponderRuntime()
    markHiddenRendererPty('pty-a')
    markHiddenRendererPty('pty-b')
    setTerminalViewAttributes(viewAttributes())

    runtime.parts.ingestion.onPtyData(
      'pty-a',
      '\x1b]4;1;rgb:00/ff/00\x07\x1b]4;1;?\x07',
      Date.now()
    )
    runtime.parts.ingestion.onPtyData('pty-b', '\x1b]4;1;?\x07', Date.now())
    await settle(runtime, 'pty-a')
    await settle(runtime, 'pty-b')

    expect(replies).toEqual([
      { ptyId: 'pty-a', data: '\x1b]4;1;rgb:0000/ffff/0000\x1b\\' },
      { ptyId: 'pty-b', data: '\x1b]4;1;rgb:cccc/0000/0000\x1b\\' }
    ])
  })

  it('tracks SET mutations parsed from a seed without replying, like renderer replay', async () => {
    // Restored OSC SETs update theme state like visible xterm, while replay remains silent.
    const { runtime, replies } = createResponderRuntime()
    markHiddenRendererPty('pty-seedset')
    setTerminalViewAttributes(viewAttributes())

    runtime.parts.screens.seedHeadlessTerminal(
      'pty-seedset',
      'restored\x1b]4;1;#00ff00\x07\x1b]4;1;?\x07'
    )
    await settle(runtime, 'pty-seedset')
    expect(replies).toEqual([])

    runtime.parts.ingestion.onPtyData('pty-seedset', '\x1b]4;1;?\x07', Date.now())
    await settle(runtime, 'pty-seedset')
    expect(replies.map((reply) => reply.data)).toEqual(['\x1b]4;1;rgb:0000/ffff/0000\x1b\\'])
  })

  it('clears per-PTY overrides when a new push lands (theme apply parity)', async () => {
    const { runtime, replies } = createResponderRuntime()
    markHiddenRendererPty('pty-clear')
    setTerminalViewAttributes(viewAttributes())

    runtime.parts.ingestion.onPtyData('pty-clear', '\x1b]11;#ffffff\x07', Date.now())
    await settle(runtime, 'pty-clear')

    // Changed theme pushes reset OSC SET overlays like visible xterm ThemeService._setTheme.
    setTerminalViewAttributes(viewAttributes({ background: [0x10, 0x20, 0x30] }))
    runtime.parts.ingestion.onPtyData('pty-clear', '\x1b]11;?\x07', Date.now())
    await settle(runtime, 'pty-clear')

    expect(replies.map((reply) => reply.data)).toEqual(['\x1b]11;rgb:1010/2020/3030\x1b\\'])
  })
})

it('delivers a late GJC launch once through split VT queries, but not through repaints or a replaced process', async () => {
  // This fixture models a local POSIX pty-master foreground observation; pin the host platform so
  // Windows runs exercise the exact same POSIX observation path rather than routing to ConPTY checks.
  const realPlatform = process.platform
  Object.defineProperty(process, 'platform', { configurable: true, value: 'linux' })
  vi.useFakeTimers({
    toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval']
  })
  vi.setSystemTime(0)
  const { runtime } = createResponderRuntime()
  const writes = new Map<string, string[]>()
  runtime.parts.ptyHost.setPtyController({
    write: (id, data, inputKind) => {
      writes.get(id)?.push(data)
      runtime.parts.records.terminalRunFacts.recordInput(id, inputKind, data)
      if (data.includes('GJC late composer fixture')) {
        if (id === 'gjc-competing-input') {
          runtime.parts.records.terminalRunFacts.recordInput(id, 'orchestration', 'other input')
        } else if (id === 'gjc-shell-return') {
          runtime.parts.ingestion.onPtyData(id, '\x1b]133;D\x07', Date.now())
        }
      }
      return true
    },
    kill: () => true,
    getForegroundProcess: async () => 'gjc',
    supportsForegroundObservation: () => true,
    inspectProcess: async (ptyId) => {
      const shell = ptyId === 'gjc-shell'
      const pasted = writes.get(ptyId)?.some((data) => data.includes('GJC late composer fixture'))
      const processName = shell ? 'bash' : ptyId === 'gjc-foreign' ? 'codex' : 'gjc'
      return {
        foregroundProcess: processName,
        hasChildProcesses: !shell,
        foregroundObservation: {
          ptyId,
          ptyIncarnationId: runtime.parts.records.ptysById.get(ptyId)?.incarnationId ?? 'inc-1',
          authorityGeneration: 'fixture',
          observationEpoch: 1,
          capturedAgeMs: 0,
          verdict: 'observed',
          source: 'pty-master',
          foregroundKind: shell ? 'shell' : 'non-shell',
          foregroundPgid: ptyId === 'gjc-changed-process' && pasted ? 44 : 43,
          processName
        }
      }
    },
    getSize: () => ({ cols: 100, rows: 30 })
  })
  const { records, registry, ingestion, input, output } = runtime.parts
  const realSend = input.sendTerminalAgentPrompt.bind(input)
  const send = vi.spyOn(input, 'sendTerminalAgentPrompt').mockImplementation(async (...args) => {
    const target = records.getLivePtyForHandle(args[0])?.pty.ptyId
    const receipt = await realSend(...args)
    if (target === 'gjc-receipt-lost') {
      throw new Error('receipt lost after Enter')
    }
    return receipt
  })
  const submittedOnce = {
    'gjc-stable': true,
    'gjc-receipt-lost': true,
    'gjc-setup-finished': true
  } as const
  const rawSpans = new Map<string, [number, number][]>()
  const fallback = new Map<string, number>()
  const registered = new Map<string, PromiseWithResolvers<void>>()
  const delayed = Promise.withResolvers<void>()
  const expired = Promise.withResolvers<void>()
  const expireOnEntry = Promise.withResolvers<unknown>()
  const realAdd = records.terminalWaiters.add.bind(records.terminalWaiters)
  const add = vi.spyOn(records.terminalWaiters, 'add').mockImplementation((waiter) => {
    realAdd(waiter)
    if (waiter.gjcLaunch) {
      registered.get(waiter.ptyId)?.resolve()
    }
  })
  const realWait = input.terminalWait.wait.bind(input.terminalWait)
  const wait = vi.spyOn(input.terminalWait, 'wait').mockImplementation(async (handle, options) => {
    const ptyId = options?.gjcLaunch?.ptyId
    if (ptyId) {
      fallback.set(ptyId, Date.now())
    }
    if (ptyId === 'gjc-late-registration') {
      await delayed.promise
    } else if (ptyId === 'gjc-expired-registration') {
      await expired.promise
    }
    try {
      return await realWait(handle, options)
    } catch (error) {
      if (ptyId === 'gjc-expired-registration') {
        expireOnEntry.resolve(error)
      }
      throw error
    }
  })
  const sweeps: Promise<void>[] = []
  const realSweep = IdlePaneSweep.prototype.run
  const sweep = vi.spyOn(IdlePaneSweep.prototype, 'run').mockImplementation(function (
    this: IdlePaneSweep
  ) {
    const done = realSweep.call(this)
    sweeps.push(done)
    return done
  })
  const advance = async (ms: number) => {
    await vi.advanceTimersByTimeAsync(ms)
    await Promise.all(sweeps.splice(0))
  }
  const emptyFrame =
    '\u2502 > Type your message... Alt+Enter: Queue (busy) \u00b7 Shift+Tab: Thinking \u00b7 Ctrl+L: Model \u00b7 C\u2026 \u2502\r\n\u2570\u2500\u256f\x1b[1A\x1b[5G\x1b[?25l'
  const names = [
    'stable',
    'redraw',
    'incomplete',
    'mixed',
    'typed',
    'user-input',
    'trust',
    'replaced',
    'shell',
    'foreign',
    'changed-process',
    'competing-input',
    'shell-return',
    'existing-input',
    'receipt-lost',
    'abort',
    'exited',
    'late-registration',
    'setup-finished',
    'setup-remains',
    'expired-registration'
  ]
  const results = new Map<string, boolean>()
  const fixtures = names.map((name) => {
    const ptyId = `gjc-${name}`
    writes.set(ptyId, [])
    rawSpans.set(ptyId, [])
    registered.set(ptyId, Promise.withResolvers<void>())
    markHiddenRendererPty(ptyId)
    registry.registerPty(ptyId, 'fixture-worktree')
    const pty = records.ptysById.get(ptyId)!
    pty.launchAgent = 'gajae-code'
    records.terminalIdentity.setPtyIncarnationId(pty, 'inc-1')
    records.issuePtyHandle(pty)
    if (name === 'existing-input') {
      records.terminalRunFacts.recordInput(ptyId, 'driving', 'prior user input')
    }
    const handle = [...records.handles.keys()].at(-1)!
    const ingress = new PtyStartupIngress({
      resolveHostColors: () => ({ foreground: '#aabbcc', background: '#112233' }),
      write: (data) => writes.get(ptyId)?.push(data),
      onEmission: ({ data, rawStartSeq, rawEndSeq, transformed, consumedColorQuery }) => {
        rawSpans.get(ptyId)?.push([rawStartSeq, rawEndSeq])
        ingestion.onPtyData(
          ptyId,
          data,
          Date.now(),
          rawEndSeq - rawStartSeq,
          transformed,
          consumedColorQuery
        )
      }
    })
    ingress.accept('\x1b[?2004l')
    const stop = new AbortController()
    const result = deliverTerminalAgentLaunchPrompt({
      runtime,
      handle,
      agent: 'gajae-code',
      freshLaunch: true,
      ...(name === 'receipt-lost' ? {} : { signal: stop.signal }),
      terminalCreation: { handle, ptyId, incarnationId: 'inc-1' },
      text: 'GJC late composer fixture'
    }).then((delivered) => results.set(ptyId, delivered))
    return { name, ptyId, pty, ingress, result, stop }
  })
  const settlePaint = () => Promise.all(fixtures.map(({ ptyId }) => settle(runtime, ptyId)))
  try {
    await settlePaint()
    await advance(7_200)
    for (const { name, ingress } of fixtures) {
      const editor = name === 'typed' ? emptyFrame.replace('\x1b[5G', '\x1b[26G') : emptyFrame
      const dialog =
        name === 'trust'
          ? '\x1b[2J\x1b[HDo you trust the files in this folder?\r\n'
          : name.startsWith('setup-')
            ? '\x1b[2J\x1b[HFrictionless onboarding\r\n'
            : ''
      ingress.accept(`\x1b[?2004h\x1b]0;GJC: w\x07${dialog}${editor}`)
    }
    await settlePaint()
    await advance(800)
    expect([...fallback.values()]).toEqual(fixtures.map(() => 8_000))
    // The wrapped call returns only when the wait ends; observe the actual lazy waiter's registration.
    await Promise.all(
      fixtures
        .filter(({ name }) => !name.endsWith('-registration'))
        .map(({ ptyId }) => registered.get(ptyId)!.promise)
    )
    await advance(1_000)
    const replaced = fixtures.find(({ name }) => name === 'replaced')!
    records.terminalIdentity.setPtyIncarnationId(replaced.pty, 'inc-2')
    records.terminalRunFacts.recordInput('gjc-user-input', 'driving', 'x')
    fixtures.find(({ name }) => name === 'abort')!.stop.abort()
    runtime.parts.exits.onPtyExit('gjc-exited', 1)
    for (const name of ['setup-finished', 'setup-remains']) {
      expect(writes.get(`gjc-${name}`), name).toEqual([])
    }
    const completed = fixtures.find(({ name }) => name === 'setup-finished')!
    records.terminalRunFacts.recordInput(completed.ptyId, 'driving', '\r', Date.now(), true)
    completed.ingress.accept(`\x1b[2J\x1b[H${emptyFrame}`)
    await settlePaint()
    const stable = fixtures[0]!
    for (let pulse = 0; pulse < 26; pulse++) {
      for (const { name, ingress } of fixtures) {
        if (name === 'exited') {
          continue
        }
        if (name === 'incomplete') {
          if (pulse === 0) {
            ingress.accept('\x1b[')
          }
          continue
        }
        if (name === 'redraw' || name === 'late-registration') {
          ingress.accept(`\x1b[2J\x1b[H${emptyFrame}`)
        }
        if (name === 'mixed') {
          ingress.accept('\x1b]11;#112233\x07')
        }
        ingress.accept('\x1b]11;?\x1b')
        ingress.accept('\\\x1b[')
        ingress.accept('c')
      }
      await settlePaint()
      if (pulse === 1) {
        delayed.resolve()
        await registered.get('gjc-late-registration')!.promise
      }
      // Don't read another screen or progress the clock while the current sweep is yielding between panes.
      await advance(pulse === 25 ? 1_000 : 2_000)
    }
    expect(Date.now()).toBe(60_000)
    for (const { ptyId } of fixtures.slice(0, -1)) {
      expect(results.get(ptyId), ptyId).toBe(Object.hasOwn(submittedOnce, ptyId))
      expect(records.terminalWaiters.forPty(ptyId), ptyId).toHaveLength(0)
    }
    expired.resolve()
    const expiredOutcome = await Promise.race([
      expireOnEntry.promise,
      registered.get('gjc-expired-registration')!.promise
    ])
    expect(expiredOutcome).toEqual(new Error('timeout'))
    await fixtures.at(-1)!.result
    expect(results.get('gjc-expired-registration')).toBe(false)
    expect(records.terminalWaiters.forPty('gjc-expired-registration')).toHaveLength(0)
    expect(
      writes
        .get(stable.ptyId)
        ?.filter((data) => data.includes('GJC late composer fixture') || data === '\r')
    ).toEqual(['\x1b[200~GJC late composer fixture\x1b[201~', '\r'])
    expect(writes.get(stable.ptyId)?.filter((data) => data.startsWith('\x1b]11;'))).toEqual(
      Array.from({ length: 26 }, () => '\x1b]11;rgb:1111/2222/3333\x1b\\')
    )
    expect(writes.get(stable.ptyId)?.filter((data) => data === '\x1b[?1;2c')).toHaveLength(26)
    const spans = rawSpans.get(stable.ptyId)!
    expect(spans.map(([start]) => start)).toEqual([0, ...spans.slice(0, -1).map(([, end]) => end)])
    expect(spans.at(-1)?.[1]).toBe(stable.ingress.acceptedRawSequence)
    expect(output.getPtyOutputSequence(stable.ptyId)).toBe(stable.ingress.acceptedRawSequence)
    expect(stable.pty.lastOutputAt).toBe(59_000)
    for (const { ptyId } of fixtures.slice(1)) {
      expect(
        writes
          .get(ptyId)
          ?.filter((data) => data.includes('GJC late composer fixture') || data === '\r'),
        ptyId
      ).toEqual(
        ['gjc-receipt-lost', 'gjc-setup-finished'].includes(ptyId)
          ? ['\x1b[200~GJC late composer fixture\x1b[201~', '\r']
          : ['gjc-changed-process', 'gjc-competing-input', 'gjc-shell-return'].includes(ptyId)
            ? ['\x1b[200~GJC late composer fixture\x1b[201~']
            : []
      )
    }
  } finally {
    for (const { ptyId, ingress, stop } of fixtures) {
      stop.abort()
      ingress.drainAndClose()
      runtime.parts.exits.onPtyExit(ptyId, 0)
    }
    delayed.resolve()
    expired.resolve()
    await Promise.all(fixtures.map(({ result }) => result))
    sweep.mockRestore()
    wait.mockRestore()
    add.mockRestore()
    send.mockRestore()
    Object.defineProperty(process, 'platform', { configurable: true, value: realPlatform })
    vi.useRealTimers()
  }
})

it('admits first Windows GJC input only for the current owner’s one attached launch chain', async () => {
  const root = {
    pid: 703,
    ppid: 650,
    name: 'powershell.exe',
    command: 'powershell.exe',
    creationTimeMs: 1_000
  }
  const agent = {
    pid: 710,
    ppid: 703,
    name: 'bun.exe',
    command:
      'bun.exe C:\\npm\\node_modules\\@gajae-code\\coding-agent\\bin\\gjc.js --mpreset fixture',
    creationTimeMs: 2_000
  }
  const other = { pid: 711, ppid: 703, name: 'cmd.exe', command: 'cmd.exe', creationTimeMs: 3_000 }
  const rows = vi.spyOn(windowsProcessTable, 'readWindowsProcessTableFresh')
  const attached = vi.spyOn(windowsConsole, 'readWindowsConsoleAttachedProcessIds')
  const host = { remote: false, windows: true, shellAloneProvable: true }
  const startup = { launchObservedAt: 1_500 }
  const expected: ExactAgentName = { named: false, gjcStartup: startup }
  const controller: Parameters<typeof readLaunchedAgentForeground>[0] = {
    getForegroundProcess: async () => 'gjc.exe',
    listProcesses: async () => [
      { id: 'pty', incarnationId: 'inc-1', rootProcessId: root.pid, cwd: '', title: '' }
    ]
  }
  try {
    rows.mockResolvedValue([root, agent, other])
    attached.mockResolvedValue(new Set([root.pid, agent.pid]))
    expect(
      await readLaunchedAgentForeground(controller, host, 'pty', 'gajae-code', 'inc-1', expected)
    ).toBe('agent')
    expect(expected.launchIdentity).toBe('703:1000/710:2000')
    expect(
      await readLaunchedAgentForeground(controller, host, 'pty', 'gajae-code', 'inc-1', {
        named: false,
        gjcStartup: { launchObservedAt: 999 }
      })
    ).toBe('unknown')
    rows
      .mockResolvedValueOnce([root, agent, other])
      .mockResolvedValueOnce([root, agent, other])
      .mockResolvedValueOnce([root, { ...agent, creationTimeMs: 2_500 }, other])
    expect(
      await readLaunchedAgentForeground(controller, host, 'pty', 'gajae-code', 'inc-1', {
        named: false,
        gjcStartup: startup
      })
    ).toBe('unknown')
    rows
      .mockResolvedValueOnce([root, agent, other])
      .mockResolvedValueOnce([root, agent, other])
      .mockResolvedValueOnce([{ ...root, creationTimeMs: 1_500 }, agent, other])
    expect(
      await readLaunchedAgentForeground(controller, host, 'pty', 'gajae-code', 'inc-1', {
        named: false,
        gjcStartup: startup
      })
    ).toBe('unknown')
    rows.mockResolvedValue([root, { ...agent, name: 'gjc.exe', command: 'gjc.exe --mode=acp' }])
    expect(
      await readLaunchedAgentForeground(controller, host, 'pty', 'gajae-code', 'inc-1', {
        named: false,
        gjcStartup: startup
      })
    ).toBe('unknown')
    rows.mockResolvedValue([root, agent, other])
    attached.mockResolvedValue(new Set([root.pid, agent.pid, other.pid]))
    expect(
      await readLaunchedAgentForeground(controller, host, 'pty', 'gajae-code', 'inc-1', {
        named: false,
        gjcStartup: startup
      })
    ).toBe('unknown')
    attached.mockResolvedValue(new Set([root.pid]))
    expect(
      await readLaunchedAgentForeground(controller, host, 'pty', 'gajae-code', 'inc-1', {
        named: false,
        gjcStartup: startup
      })
    ).toBe('unknown')
    expect(
      await readLaunchedAgentForeground(controller, host, 'pty', 'gajae-code', 'inc-2', {
        named: false,
        gjcStartup: startup
      })
    ).toBe('unknown')
  } finally {
    rows.mockRestore()
    attached.mockRestore()
  }
})

it('requires a fresh foreground name before accepting remote GJC startup evidence', async () => {
  const exact: ExactAgentName = { named: false, gjcStartup: { launchObservedAt: 1 } }
  const evidence = {
    verdict: 'live' as const,
    processName: 'gjc',
    fence: {
      platform: 'posix' as const,
      shellPid: 10,
      shellStartTime: '1',
      tty: '/dev/ttys001',
      foregroundPgid: 42,
      process: { pid: 43, startTime: '2' }
    },
    authorityGeneration: 'gen',
    observationEpoch: 1,
    capturedAgeMs: 500,
    ptyId: 'pty',
    ptyIncarnationId: 'inc'
  }
  const controller: NonNullable<Parameters<typeof readLaunchedAgentForeground>[0]> = {
    inspectProcess: async () => ({
      foregroundProcess: 'gjc',
      hasChildProcesses: false,
      foregroundProcessEvidence: evidence
    }),
    getForegroundProcess: async () => 'gjc',
    confirmForegroundProcess: async () => 'bash'
  }
  const host = { remote: true, windows: false }
  expect(
    await readLaunchedAgentForeground(controller, host, 'pty', 'gajae-code', 'inc', exact)
  ).toBe('unknown')
  expect(exact.launchIdentity).toBeUndefined()
  controller.confirmForegroundProcess = async () => 'gjc'
  expect(
    await readLaunchedAgentForeground(controller, host, 'pty', 'gajae-code', 'inc', exact)
  ).toBe('agent')
  expect(exact.launchIdentity).toBe('gen/42/43:2')
})

describe('restore color state (#58726)', () => {
  // A fixed ingest time; nothing here depends on the clock.
  const RESTORE_AT = 1_000
  it('reports the sets and resets the program made since the last theme push, in order', async () => {
    const { runtime } = createResponderRuntime()
    markHiddenRendererPty('pty-restore')
    setTerminalViewAttributes(viewAttributes())
    runtime.parts.ingestion.onPtyData(
      'pty-restore',
      '\x1b]11;#204060\x07\x1b]4;1;#00ff00\x07\x1b]4;2;#0000ff\x07\x1b]12;#ffffff\x07',
      RESTORE_AT
    )
    runtime.parts.ingestion.onPtyData(
      'pty-restore',
      '\x1b]11;#406020\x07\x1b]104\x07\x1b]4;3;#123456\x07\x1b]112\x07',
      RESTORE_AT
    )
    await settle(runtime, 'pty-restore')

    // The renderer replays this onto a pane that still holds 4;1, 4;2 and 12 from before it hid.
    expect(
      runtime.parts.screens.readHeadlessTerminalColorState(
        'pty-restore',
        runtime.parts.output.getPtyOutputSequence('pty-restore')
      )
    ).toEqual({
      ansiReset: true,
      ansi: [[3, [0x12, 0x34, 0x56]]],
      special: [
        ['background', [0x40, 0x60, 0x20]],
        ['cursor', null]
      ]
    })
  })

  it('reports nothing while the model still has bytes the pane may have painted unparsed', async () => {
    const { runtime } = createResponderRuntime()
    markHiddenRendererPty('pty-lag')
    setTerminalViewAttributes(viewAttributes())
    runtime.parts.ingestion.onPtyData('pty-lag', '\x1b]11;#204060\x07', RESTORE_AT)
    await settle(runtime, 'pty-lag')
    // The pane may already show this newer color; replaying the older one would overwrite it.
    runtime.parts.ingestion.onPtyData('pty-lag', '\x1b]11;#406020\x07', RESTORE_AT)

    expect(
      runtime.parts.screens.readHeadlessTerminalColorState(
        'pty-lag',
        runtime.parts.output.getPtyOutputSequence('pty-lag')
      )
    ).toBeUndefined()
  })
})
