/** Verify emulator reply parity, per-chunk ownership, replay silence and capture races. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'
import { HeadlessEmulator } from '../../../daemon/emulation/headless-emulator'
import {
  _resetHiddenRendererPtyDeliveryGateForTest,
  markHiddenRendererPty,
  unmarkHiddenRendererPty
} from '../../../ipc/pty/delivery/pty-hidden-delivery-gate'
import {
  _resetTerminalModelQueryAuthorityForTest,
  markNativeWindowsConptyPty
} from './terminal-model-query-authority'
import {
  _resetTerminalViewAttributesForTest,
  setTerminalViewAttributes
} from '../view/terminal-view-attribute-store'
import type {
  TerminalViewAttributes,
  TerminalViewRgb
} from '../../../../shared/terminal/protocol/queries/terminal-view-attributes'
import type { TerminalInputKind } from '../../../../shared/terminal/input/terminal-input-kind'
import type { TerminalSideEffectFact } from '../../../../shared/terminal/output/terminal-side-effect-facts'
import { seedHeadlessTerminalFromSpawnResult } from '../../../ipc/pty/pane/terminal-spawn-restore'

const QUERY_BATCH = '\x1b[c\x1b]11;?\x07\x1b[?996n'

const settingsState = {
  terminalMainSideEffectAuthority: true as boolean,
  terminalHiddenDeliveryGate: true as boolean,
  terminalModelQueryAuthority: true as boolean
}

const store = {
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
}

type RendererBufferStub = { data: string; cols: number; rows: number }

/** The PTY's foreground as a fresh pty-master read reports it. */
type ForegroundStub = {
  current: { kind: 'shell' | 'non-shell'; name: string; pgid: number }
}

function createResponderRuntime(
  opts: { rendererBuffer?: RendererBufferStub; foreground?: ForegroundStub } = {}
) {
  const foreground = opts.foreground
  const runtime = new OrcaRuntimeService(store)
  const replies: { ptyId: string; data: string }[] = []
  const inputKinds: TerminalInputKind[] = []
  runtime.setPtyController({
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
      : {}),
    ...(foreground
      ? {
          supportsForegroundObservation: () => true,
          inspectProcess: async (ptyId: string) => ({
            foregroundProcess: foreground.current.name,
            hasChildProcesses: true,
            foregroundObservation: {
              ptyId,
              ptyIncarnationId: 'incarnation-1',
              authorityGeneration: 'generation-1',
              observationEpoch: 1,
              capturedAgeMs: 0,
              verdict: 'observed' as const,
              source: 'pty-master' as const,
              foregroundKind: foreground.current.kind,
              processName: foreground.current.name,
              foregroundPgid: foreground.current.pgid
            }
          })
        }
      : {})
  })
  return { runtime, replies, inputKinds }
}

/** Awaits the per-PTY emulator writeChain so queued chunk links (and the
 *  replies they forward) have settled. */
async function settle(runtime: OrcaRuntimeService, ptyId: string): Promise<void> {
  await runtime.serializeMainTerminalBuffer(ptyId)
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
    const releaseA = runtime.registerRemoteTerminalViewSubscriber('pty-r')
    const releaseB = runtime.registerRemoteTerminalViewSubscriber('pty-r')
    expect(runtime.hasRemoteTerminalViewSubscriber('pty-r')).toBe(true)

    runtime.onPtyData('pty-r', QUERY_BATCH, Date.now())
    await settle(runtime, 'pty-r')
    expect(replies).toEqual([])

    releaseA()
    releaseA()
    expect(runtime.hasRemoteTerminalViewSubscriber('pty-r')).toBe(true)
    runtime.onPtyData('pty-r', QUERY_BATCH, Date.now())
    await settle(runtime, 'pty-r')
    expect(replies).toEqual([])

    releaseB()
    expect(runtime.hasRemoteTerminalViewSubscriber('pty-r')).toBe(false)
    runtime.onPtyData('pty-r', QUERY_BATCH, Date.now())
    await settle(runtime, 'pty-r')
    expect(replies.map((reply) => reply.data)).toEqual([
      '\x1b[?1;2c',
      '\x1b]11;rgb:1e1e/1e1e/2e2e\x1b\\',
      '\x1b[?997;1n'
    ])
  })

  // #32944: a paired desktop pauses a background pane's stream, so the DA1 fish waits on reaches no xterm.
  it('answers while the only remote view has paused its output, and yields once it resumes', async () => {
    const { runtime, replies } = createResponderRuntime()
    markHiddenRendererPty('pty-paused')
    let paused = true
    const releasePaused = runtime.registerRemoteTerminalViewSubscriber('pty-paused', () => paused)

    runtime.onPtyData('pty-paused', '\x1b[c', Date.now())
    await settle(runtime, 'pty-paused')
    expect(replies.map((reply) => reply.data)).toEqual(['\x1b[?1;2c'])

    paused = false
    runtime.onPtyData('pty-paused', '\x1b[c', Date.now())
    await settle(runtime, 'pty-paused')
    expect(replies).toHaveLength(1)

    // A second, receiving view keeps authority even while the first pauses again.
    paused = true
    const releaseLive = runtime.registerRemoteTerminalViewSubscriber('pty-paused', () => false)
    runtime.onPtyData('pty-paused', '\x1b[c', Date.now())
    await settle(runtime, 'pty-paused')
    expect(replies).toHaveLength(1)

    releaseLive()
    releasePaused()
    runtime.onPtyData('pty-paused', '\x1b[c', Date.now())
    await settle(runtime, 'pty-paused')
    expect(replies).toHaveLength(2)
  })

  it('yields to a phone-fitted mobile view but answers for a passive desktop-size one', async () => {
    const { runtime, replies } = createResponderRuntime()
    markHiddenRendererPty('pty-fit')
    runtime.registerRemoteTerminalViewSubscriber('pty-fit', () => false, 'client-1')
    await runtime.handleMobileSubscribe('pty-fit', 'client-1', { cols: 40, rows: 20 })
    runtime.onPtyData('pty-fit', '\x1b[6n', 1_000)
    await settle(runtime, 'pty-fit')
    expect(replies).toEqual([])

    markHiddenRendererPty('pty-passive')
    runtime.setMobileDisplayMode('pty-passive', 'desktop')
    runtime.registerRemoteTerminalViewSubscriber('pty-passive', () => false, 'client-1')
    await runtime.handleMobileSubscribe('pty-passive', 'client-1', { cols: 40, rows: 20 })
    runtime.onPtyData('pty-passive', '\x1b[6n', 1_000)
    await settle(runtime, 'pty-passive')
    expect(replies.map((reply) => reply.data)).toEqual(['\x1b[1;1R'])
  })
})

describe('main-side replay guard', () => {
  it('never answers queries embedded in a seeded snapshot, then answers live bytes', async () => {
    const { runtime, replies } = createResponderRuntime()
    setTerminalViewAttributes(viewAttributes())
    markHiddenRendererPty('pty-seed')

    runtime.seedHeadlessTerminal('pty-seed', `restored prompt${QUERY_BATCH}`)
    await settle(runtime, 'pty-seed')
    expect(replies).toEqual([])

    runtime.onPtyData('pty-seed', QUERY_BATCH, Date.now())
    await settle(runtime, 'pty-seed')
    expect(replies.map((reply) => reply.data)).toEqual([
      '\x1b[?1;2c',
      '\x1b]11;rgb:1e1e/1e1e/2e2e\x1b\\',
      '\x1b[?997;1n'
    ])
  })
})

describe('kitty flag re-seed parity (terminal-query-authority.md §kitty)', () => {
  it('answers ?u with the persisted snapshot flags after a re-seed, silently applied', async () => {
    const { runtime, replies } = createResponderRuntime()
    markHiddenRendererPty('pty-kitty')

    // Warm-reattach kitty flags seed state and must emit no replies.
    runtime.seedHeadlessTerminal('pty-kitty', 'restored prompt', undefined, {
      kittyKeyboardFlags: 5
    })
    await settle(runtime, 'pty-kitty')
    expect(replies).toEqual([])

    runtime.onPtyData('pty-kitty', '\x1b[?u', Date.now())
    await settle(runtime, 'pty-kitty')
    expect(replies.map((reply) => reply.data)).toEqual(['\x1b[?5u'])
  })
})

describe('ingestion-time ownership capture', () => {
  const DA1 = '\x1b[c'

  it('still answers when the hidden mark flips off between ingestion and the async write', async () => {
    const { runtime, replies } = createResponderRuntime()
    markHiddenRendererPty('pty-race')

    runtime.onPtyData('pty-race', DA1, Date.now())
    // Flip before the queued writeChain link runs: the captured decision wins.
    unmarkHiddenRendererPty('pty-race')
    await settle(runtime, 'pty-race')

    expect(replies.map((reply) => reply.data)).toEqual(['\x1b[?1;2c'])
  })
})

describe('stale writeChain links after dispose', () => {
  const DA1 = '\x1b[c'

  it('never injects a stale reply into a successor PTY reusing the session id', async () => {
    const { runtime, replies } = createResponderRuntime()
    markHiddenRendererPty('pty-reuse')

    // Daemon respawns reuse session ids: dispose with the flagged link still
    // queued, then re-create the same id before the link runs.
    runtime.onPtyData('pty-reuse', DA1, Date.now())
    runtime.onPtyExit('pty-reuse', 0)
    runtime.onPtyData('pty-reuse', 'fresh shell banner', Date.now())
    await settle(runtime, 'pty-reuse')

    expect(replies).toEqual([])
  })
})

describe('ConPTY DA1 override', () => {
  it('retrofits the override when the spawn mark lands after data created the emulator', async () => {
    const { runtime, replies } = createResponderRuntime()
    markHiddenRendererPty('pty-win-late')

    // Daemon warm-reattach flush: stream data creates the emulator before
    // the awaited spawn response marks the PTY native-Windows.
    runtime.onPtyData('pty-win-late', 'warm reattach flush', Date.now())
    markNativeWindowsConptyPty('pty-win-late')

    runtime.onPtyData('pty-win-late', '\x1b[c', Date.now())
    await settle(runtime, 'pty-win-late')

    expect(replies.map((reply) => reply.data)).toEqual(['\x1b[?61;4c'])
  })
})

describe('HeadlessEmulator forwarding window', () => {
  it('keeps the ConPTY override inside the forwarding window', async () => {
    const onQueryReply = vi.fn()
    const emulator = new HeadlessEmulator({ cols: 80, rows: 24, onQueryReply })
    emulator.installConptyPrimaryDeviceAttributesOverride()
    try {
      // Unflagged (replayed/seeded) DA1 must answer no one even with the
      // override installed.
      await emulator.write('\x1b[c')
      expect(onQueryReply).not.toHaveBeenCalled()

      await emulator.write('\x1b[c', { forwardQueryReplies: true })
      expect(onQueryReply).toHaveBeenCalledTimes(1)
      expect(onQueryReply).toHaveBeenCalledWith('\x1b[?61;4c')
    } finally {
      emulator.dispose()
    }
  })
})

describe('view-attribute bridge replies (after renderer push)', () => {
  it('stays silent before the first push, then answers the same query after it', async () => {
    const { runtime, replies } = createResponderRuntime()
    markHiddenRendererPty('pty-first')

    runtime.onPtyData('pty-first', '\x1b]11;?\x07\x1b[?996n', Date.now())
    await settle(runtime, 'pty-first')
    // No fabricated defaults: silence is the documented hidden status quo.
    expect(replies).toEqual([])

    setTerminalViewAttributes(viewAttributes())
    runtime.onPtyData('pty-first', '\x1b]11;?\x07', Date.now())
    await settle(runtime, 'pty-first')
    expect(replies.map((reply) => reply.data)).toEqual(['\x1b]11;rgb:1e1e/1e1e/2e2e\x1b\\'])
  })
})

describe('mode 2031 DECRQM', () => {
  const DECRQM_2031 = '\x1b[?2031$p'

  it('reports the subscription in parse order and leaves other modes to xterm', async () => {
    const { runtime, replies } = createResponderRuntime()
    markHiddenRendererPty('pty-2031')

    for (const chunk of [
      DECRQM_2031,
      '\x1b[?2031h',
      DECRQM_2031,
      '\x1b[?2031l',
      `${DECRQM_2031}\x1b[?2026$p`,
      `\x1b[?1049;2031h${DECRQM_2031}`,
      `\x1bc${DECRQM_2031}`
    ]) {
      runtime.onPtyData('pty-2031', chunk, Date.now())
    }
    await settle(runtime, 'pty-2031')

    expect(replies.map((reply) => reply.data)).toEqual([
      '\x1b[?2031;2$y',
      '\x1b[?2031;1$y',
      '\x1b[?2031;2$y',
      '\x1b[?2026;2$y',
      '\x1b[?2031;1$y',
      '\x1b[?2031;2$y'
    ])
  })

  it('stays silent while a viewer owns the queries, yet keeps the subscription it saw', async () => {
    const { runtime, replies } = createResponderRuntime()
    markHiddenRendererPty('pty-2031-view')
    const release = runtime.registerRemoteTerminalViewSubscriber('pty-2031-view')

    runtime.onPtyData('pty-2031-view', `\x1b[?2031h${DECRQM_2031}`, Date.now())
    await settle(runtime, 'pty-2031-view')
    expect(replies).toEqual([])

    release()
    runtime.onPtyData('pty-2031-view', DECRQM_2031, Date.now())
    await settle(runtime, 'pty-2031-view')
    expect(replies.map((reply) => reply.data)).toEqual(['\x1b[?2031;1$y'])
  })

  it('answers set from a model seeded after a restart, whose snapshot omits the DECSET', async () => {
    const { runtime, replies } = createResponderRuntime()
    markHiddenRendererPty('pty-2031-restart')

    seedHeadlessTerminalFromSpawnResult(runtime, {
      id: 'pty-2031-restart',
      isReattach: true,
      snapshot: 'restored prompt',
      snapshotMode2031Subscribed: true
    })
    runtime.onPtyData('pty-2031-restart', DECRQM_2031, Date.now())
    await settle(runtime, 'pty-2031-restart')
    expect(replies.map((reply) => reply.data)).toEqual(['\x1b[?2031;1$y'])
  })

  it('answers set when output during the reattach built the model before the seed', async () => {
    const { runtime, replies } = createResponderRuntime()
    markHiddenRendererPty('pty-2031-live-first')

    runtime.onPtyData('pty-2031-live-first', 'output while reattaching\r\n', Date.now())
    seedHeadlessTerminalFromSpawnResult(runtime, {
      id: 'pty-2031-live-first',
      isReattach: true,
      snapshot: 'restored prompt',
      snapshotMode2031Subscribed: true
    })
    runtime.onPtyData('pty-2031-live-first', DECRQM_2031, Date.now())
    await settle(runtime, 'pty-2031-live-first')
    expect(replies.map((reply) => reply.data)).toEqual(['\x1b[?2031;1$y'])
  })
})

describe('mode 2031 subscriber leaving the foreground', () => {
  const DECRQM_2031 = '\x1b[?2031$p'
  const SHELL = { kind: 'shell' as const, name: 'zsh', pgid: 100 }
  const TUI = { kind: 'non-shell' as const, name: 'omp', pgid: 200 }

  function watchedRuntime(ptyId: string, foreground?: ForegroundStub) {
    const { runtime, replies } = createResponderRuntime(foreground ? { foreground } : {})
    // A window consumes side effects, so main scans 2031 bytes and records its facts.
    Reflect.set(runtime, 'onTerminalSideEffects', () => {})
    runtime['setTerminalSideEffectConsumerAvailable'](true)
    const facts: string[] = []
    vi.spyOn(
      runtime as unknown as {
        recordTerminalSideEffectFact: (id: string, fact: TerminalSideEffectFact) => void
      },
      'recordTerminalSideEffectFact'
    ).mockImplementation((_id, fact) => {
      facts.push(fact.kind)
    })
    markHiddenRendererPty(ptyId)
    return { runtime, replies, facts }
  }

  /** The stubbed foreground reads resolve in microtasks; let a subscribe's or a recheck's read land. */
  const settleReads = async (): Promise<void> => {
    for (let tick = 0; tick < 10; tick += 1) {
      await Promise.resolve()
    }
  }

  it('retires a program that ended without DECRST once the shell is back in front', async () => {
    const foreground: ForegroundStub = { current: TUI }
    const { runtime, replies, facts } = watchedRuntime('pty-killed', foreground)
    runtime.onPtyData('pty-killed', '\x1b[?2031h', Date.now())
    await settleReads()

    // Killed without ?2031l: the shell takes the foreground back and prints its command mark.
    foreground.current = SHELL
    runtime.onPtyData('pty-killed', '\x1b]133;D;137\x07$ ', Date.now())
    await settleReads()
    expect(facts).toContain('2031-retired')

    runtime.onPtyData('pty-killed', DECRQM_2031, Date.now())
    await settle(runtime, 'pty-killed')
    expect(replies.map((reply) => reply.data)).toEqual(['\x1b[?2031;2$y'])
  })

  it('keeps the subscription while the same program stays in front', async () => {
    const foreground: ForegroundStub = { current: TUI }
    const { runtime, replies, facts } = watchedRuntime('pty-stays', foreground)
    runtime.onPtyData('pty-stays', '\x1b[?2031h', Date.now())
    await settleReads()

    runtime.emitDaemonPtyTransientFact('pty-stays', { kind: 'foreground-changed' })
    await settleReads()

    runtime.onPtyData('pty-stays', DECRQM_2031, Date.now())
    await settle(runtime, 'pty-stays')
    expect(facts).not.toContain('2031-retired')
    expect(replies.map((reply) => reply.data)).toEqual(['\x1b[?2031;1$y'])
  })

  it('keeps the shell’s own subscription across the commands it runs', async () => {
    const foreground: ForegroundStub = { current: SHELL }
    const { runtime, facts } = watchedRuntime('pty-fish', foreground)
    runtime.onPtyData('pty-fish', '\x1b[?2031h', Date.now())
    await settleReads()

    runtime.onPtyData('pty-fish', '\x1b]133;D;0\x07$ ', Date.now())
    await settleReads()
    expect(facts).not.toContain('2031-retired')
  })

  it('keeps today’s behavior where the host cannot read the foreground', async () => {
    const { runtime, replies, facts } = watchedRuntime('pty-relay')
    runtime.onPtyData('pty-relay', '\x1b[?2031h', Date.now())
    await settleReads()

    runtime.onPtyData('pty-relay', '\x1b]133;D;137\x07$ ', Date.now())
    await settleReads()

    runtime.onPtyData('pty-relay', DECRQM_2031, Date.now())
    await settle(runtime, 'pty-relay')
    expect(facts).not.toContain('2031-retired')
    expect(replies.map((reply) => reply.data)).toEqual(['\x1b[?2031;1$y'])
  })

  it('answers reset after a retirement that lands while the model holds an unfinished escape', async () => {
    const foreground: ForegroundStub = { current: TUI }
    const { runtime, replies, facts } = watchedRuntime('pty-mid-escape', foreground)
    runtime.onPtyData('pty-mid-escape', '\x1b[?2031h', Date.now())
    await settleReads()

    // The shell's prompt color arrives split right after its command mark.
    foreground.current = SHELL
    runtime.onPtyData('pty-mid-escape', '\x1b]133;D;137\x07\x1b[31', Date.now())
    await settleReads()
    expect(facts).toContain('2031-retired')

    runtime.onPtyData('pty-mid-escape', `m$ ${DECRQM_2031}`, Date.now())
    await settle(runtime, 'pty-mid-escape')
    // A program that subscribes after the retirement is answered set again.
    runtime.onPtyData('pty-mid-escape', `\x1b[?2031h${DECRQM_2031}`, Date.now())
    await settle(runtime, 'pty-mid-escape')
    expect(replies.map((reply) => reply.data)).toEqual(['\x1b[?2031;2$y', '\x1b[?2031;1$y'])
  })

  it('does not let a DECSET deferred on an unfinished tail re-subscribe after the retirement', async () => {
    const foreground: ForegroundStub = { current: TUI }
    const { runtime, facts } = watchedRuntime('pty-deferred', foreground)
    // The daemon scans the same bytes and must drop its own deferred decision.
    const providerCancels: string[] = []
    Reflect.set(Reflect.get(runtime, 'ptyController'), 'retireMode2031Pending', (ptyId: string) =>
      providerCancels.push(ptyId)
    )
    runtime.onPtyData('pty-deferred', '\x1b[?2031h', Date.now())
    await settleReads()

    // The program's last write repeats the DECSET; the shell's split prompt color defers its decision.
    foreground.current = SHELL
    runtime.onPtyData('pty-deferred', '\x1b[?2031h\x1b]133;D;137\x07\x1b[', Date.now())
    await settleReads()
    runtime.onPtyData('pty-deferred', '31m$ ', Date.now())
    await settleReads()
    expect(facts.filter((kind) => kind.startsWith('2031'))).toEqual([
      '2031-subscribe',
      '2031-retired'
    ])
    expect(providerCancels).toEqual(['pty-deferred'])
  })

  it('still resolves a 2031 sequence split across the retirement', async () => {
    const foreground: ForegroundStub = { current: TUI }
    const { runtime, facts } = watchedRuntime('pty-split', foreground)
    runtime.onPtyData('pty-split', '\x1b[?2031h', Date.now())
    await settleReads()

    foreground.current = SHELL
    runtime.onPtyData('pty-split', '\x1b]133;D;137\x07\x1b[?20', Date.now())
    await settleReads()
    runtime.onPtyData('pty-split', '31h', Date.now())
    await settleReads()
    expect(facts.filter((kind) => kind.startsWith('2031'))).toEqual([
      '2031-subscribe',
      '2031-retired',
      '2031-subscribe'
    ])
  })
})

describe('per-PTY OSC color SET layering', () => {
  it('layers an OSC 4 SET over the pushed base, isolated per PTY', async () => {
    const { runtime, replies } = createResponderRuntime()
    markHiddenRendererPty('pty-a')
    markHiddenRendererPty('pty-b')
    setTerminalViewAttributes(viewAttributes())

    runtime.onPtyData('pty-a', '\x1b]4;1;rgb:00/ff/00\x07\x1b]4;1;?\x07', Date.now())
    runtime.onPtyData('pty-b', '\x1b]4;1;?\x07', Date.now())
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

    runtime.seedHeadlessTerminal('pty-seedset', 'restored\x1b]4;1;#00ff00\x07\x1b]4;1;?\x07')
    await settle(runtime, 'pty-seedset')
    expect(replies).toEqual([])

    runtime.onPtyData('pty-seedset', '\x1b]4;1;?\x07', Date.now())
    await settle(runtime, 'pty-seedset')
    expect(replies.map((reply) => reply.data)).toEqual(['\x1b]4;1;rgb:0000/ffff/0000\x1b\\'])
  })

  it('preserves per-PTY overrides on an identical re-push (fresh renderer process)', async () => {
    const { runtime, replies } = createResponderRuntime()
    markHiddenRendererPty('pty-idem')
    setTerminalViewAttributes(viewAttributes())

    runtime.onPtyData('pty-idem', '\x1b]11;#ffffff\x07', Date.now())
    await settle(runtime, 'pty-idem')

    // Identical renderer re-pushes after reload/window activation are not theme applies and must retain OSC SET overlays.
    setTerminalViewAttributes(viewAttributes())
    runtime.onPtyData('pty-idem', '\x1b]11;?\x07', Date.now())
    await settle(runtime, 'pty-idem')

    expect(replies.map((reply) => reply.data)).toEqual(['\x1b]11;rgb:ffff/ffff/ffff\x1b\\'])
  })

  it('clears per-PTY overrides when a new push lands (theme apply parity)', async () => {
    const { runtime, replies } = createResponderRuntime()
    markHiddenRendererPty('pty-clear')
    setTerminalViewAttributes(viewAttributes())

    runtime.onPtyData('pty-clear', '\x1b]11;#ffffff\x07', Date.now())
    await settle(runtime, 'pty-clear')

    // Changed theme pushes reset OSC SET overlays like visible xterm ThemeService._setTheme.
    setTerminalViewAttributes(viewAttributes({ background: [0x10, 0x20, 0x30] }))
    runtime.onPtyData('pty-clear', '\x1b]11;?\x07', Date.now())
    await settle(runtime, 'pty-clear')

    expect(replies.map((reply) => reply.data)).toEqual(['\x1b]11;rgb:1010/2020/3030\x1b\\'])
  })
})

describe('restore color state (#58726)', () => {
  // A fixed ingest time; nothing here depends on the clock.
  const RESTORE_AT = 1_000
  it('reports the sets and resets the program made since the last theme push, in order', async () => {
    const { runtime } = createResponderRuntime()
    markHiddenRendererPty('pty-restore')
    setTerminalViewAttributes(viewAttributes())
    runtime.onPtyData(
      'pty-restore',
      '\x1b]11;#204060\x07\x1b]4;1;#00ff00\x07\x1b]4;2;#0000ff\x07\x1b]12;#ffffff\x07',
      RESTORE_AT
    )
    runtime.onPtyData(
      'pty-restore',
      '\x1b]11;#406020\x07\x1b]104\x07\x1b]4;3;#123456\x07\x1b]112\x07',
      RESTORE_AT
    )
    await settle(runtime, 'pty-restore')

    // The renderer replays this onto a pane that still holds 4;1, 4;2 and 12 from before it hid.
    expect(
      runtime.readHeadlessTerminalColorState(
        'pty-restore',
        runtime.getPtyOutputSequence('pty-restore')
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

  it('leaves slots unknown after a changed theme push, like the pane rebuilding its palette', async () => {
    const { runtime } = createResponderRuntime()
    markHiddenRendererPty('pty-theme')
    setTerminalViewAttributes(viewAttributes())
    runtime.onPtyData('pty-theme', '\x1b]11;#204060\x07\x1b]111\x07', RESTORE_AT)
    await settle(runtime, 'pty-theme')

    setTerminalViewAttributes(viewAttributes({ background: [0x10, 0x20, 0x30] }))

    expect(
      runtime.readHeadlessTerminalColorState('pty-theme', runtime.getPtyOutputSequence('pty-theme'))
    ).toBeUndefined()
  })

  it('reports nothing while the model still has bytes the pane may have painted unparsed', async () => {
    const { runtime } = createResponderRuntime()
    markHiddenRendererPty('pty-lag')
    setTerminalViewAttributes(viewAttributes())
    runtime.onPtyData('pty-lag', '\x1b]11;#204060\x07', RESTORE_AT)
    await settle(runtime, 'pty-lag')
    // The pane may already show this newer color; replaying the older one would overwrite it.
    runtime.onPtyData('pty-lag', '\x1b]11;#406020\x07', RESTORE_AT)

    expect(
      runtime.readHeadlessTerminalColorState('pty-lag', runtime.getPtyOutputSequence('pty-lag'))
    ).toBeUndefined()
  })
})
