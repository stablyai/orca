// Upgrade accumulation fix: DaemonPtyRouter previously kept authenticated sockets open to every
// discovered legacy terminal-host daemon even after it had 0 live PTYs and 0 live chat relays,
// preventing the legacy daemon's idle retirement from ever firing across upgrades.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  CLEAN_DISCONNECT_PROTOCOL_VERSION,
  PROTOCOL_VERSION
} from '../../protocol/daemon-protocol-version'
import type { DaemonPtyRouterExitEvent } from '../../protocol/daemon-pty-router-events'
import { TerminalSessionOwnerUnverifiedError } from '../../protocol/daemon-errors'
import type { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import type { DaemonIdleRetirementResult } from '../adapter/daemon-pty-adapter-options'
import { DrainedLegacyRetirementMonitor } from './daemon-legacy-idle-retirement'
import { DaemonPtyRouter } from './daemon-pty-router'

type FakeLegacyAdapter = DaemonPtyAdapter & {
  emitExit: (event: DaemonPtyRouterExitEvent) => void
  setSessions: (ids: string[]) => void
  setLiveRelays: (count: number) => void
  setInventoryErrorOnce: () => void
  listProcessesMock: ReturnType<typeof vi.fn>
  requestIdleRetirementMock: ReturnType<typeof vi.fn<() => Promise<DaemonIdleRetirementResult>>>
  disconnectOnlyMock: ReturnType<typeof vi.fn<() => Promise<void>>>
}

function createFakeAdapter(options: {
  protocolVersion: number
  sessions?: string[]
  liveRelays?: number
  retirementResult?: DaemonIdleRetirementResult
  onRequestIdleRetirement?: () => Promise<DaemonIdleRetirementResult>
  onSpawn?: () => Promise<{ id: string; exitedBeforeSpawnReply?: boolean }>
}): FakeLegacyAdapter {
  let sessions = [...(options.sessions ?? [])]
  let liveRelays = options.liveRelays ?? 0
  let retiredForIdle = false
  let failNextInventory = false
  const exitListeners = new Set<(event: DaemonPtyRouterExitEvent) => void>()
  const requestIdleRetirementMock = vi.fn<() => Promise<DaemonIdleRetirementResult>>(async () => {
    const result = options.onRequestIdleRetirement
      ? await options.onRequestIdleRetirement()
      : (options.retirementResult ??
        (sessions.length === 0 && liveRelays === 0
          ? { state: 'retiring' }
          : { state: 'busy', liveSessions: sessions.length + liveRelays, admissionReopened: true }))
    if (result.state === 'retiring') {
      retiredForIdle = true
    }
    return result
  })
  const disconnectOnlyMock = vi.fn<() => Promise<void>>(async () => {})
  const listProcessesMock = vi.fn(async () =>
    sessions.map((id) => ({
      id,
      worktreeId: 'wt-1',
      pid: 100,
      cwd: '/tmp',
      cols: 80,
      rows: 24,
      isAlive: true
    }))
  )

  const adapter = {
    protocolVersion: options.protocolVersion,
    spawn: vi.fn(async () =>
      options.onSpawn ? options.onSpawn() : { id: 'pty-new', exitedBeforeSpawnReply: false }
    ),
    listProcesses: listProcessesMock,
    listSessionsAndRelays: vi.fn(async () => {
      if (failNextInventory) {
        failNextInventory = false
        throw new Error('transient inventory error')
      }
      return {
        sessions: sessions.map((id) => ({ id, isAlive: true })),
        liveRelays
      }
    }),
    hasRetiredForIdle: vi.fn(() => retiredForIdle),
    requestIdleRetirement: requestIdleRetirementMock,
    releaseIdleRetirementFence: vi.fn(),
    disconnectOnly: disconnectOnlyMock,
    dispose: vi.fn(),
    onData: vi.fn(() => () => {}),
    onBackgroundStreamEvent: vi.fn(() => () => {}),
    onWriteUnavailable: vi.fn(() => () => {}),
    onReplay: vi.fn(() => () => {}),
    onExit: vi.fn((listener: (event: DaemonPtyRouterExitEvent) => void) => {
      exitListeners.add(listener)
      return () => exitListeners.delete(listener)
    }),
    onDisconnected: vi.fn(() => () => {}),
    getLastAuthenticatedDaemonIdentity: vi.fn(() => null),
    probePtyLiveness: async (id: string) => sessions.includes(id),
    reconcileOnStartup: async () => ({ alive: [...sessions], killed: [] }),
    emitExit: (event: DaemonPtyRouterExitEvent) => {
      for (const listener of exitListeners) {
        listener(event)
      }
    },
    setSessions: (ids: string[]) => {
      sessions = [...ids]
    },
    setLiveRelays: (count: number) => {
      liveRelays = count
    },
    setInventoryErrorOnce: () => {
      failNextInventory = true
    },
    listProcessesMock,
    requestIdleRetirementMock,
    disconnectOnlyMock
  }

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double implementing the adapter surface exercised by DaemonPtyRouter.
  return adapter as unknown as FakeLegacyAdapter
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 8; i += 1) {
    await Promise.resolve()
  }
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('DaemonPtyRouter drained legacy daemon retirement contract', () => {
  beforeEach(() => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
  })

  // STA-19717: retain unknown owners until the host can prove their process incarnation exited.
  it('retains unretired Windows generations across every automatic retirement entry point', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    vi.useFakeTimers()
    const current = createFakeAdapter({ protocolVersion: PROTOCOL_VERSION })
    const legacy = createFakeAdapter({
      protocolVersion: CLEAN_DISCONNECT_PROTOCOL_VERSION,
      sessions: ['old-pty']
    })
    const router = new DaemonPtyRouter({ current, legacy: [legacy] })
    router.onExit(() => {})
    try {
      await router.discoverLegacySessions()
      legacy.setSessions([])
      legacy.emitExit({ id: 'old-pty', code: 0 })
      await flushMicrotasks()
      await router.reconcileOnStartup(new Set())
      await expect(
        router.spawn({ sessionId: 'cold-restore', cwd: '/tmp', cols: 80, rows: 24 })
      ).resolves.toMatchObject({ id: 'pty-new' })
      await vi.advanceTimersByTimeAsync(4 * 60 * 60_000)
      expect(legacy.requestIdleRetirementMock).not.toHaveBeenCalled()
      expect(legacy.listSessionsAndRelays).toHaveBeenCalledTimes(0)
      expect(router.getLegacyAdapters()).toEqual([legacy])
      vi.spyOn(legacy, 'probePtyLiveness').mockResolvedValue(null)
      legacy.listProcessesMock.mockRejectedValue(new Error('legacy inventory unavailable'))
      await expect(
        router.spawn({ sessionId: 'unowned', cwd: '/tmp', cols: 80, rows: 24 })
      ).rejects.toBeInstanceOf(TerminalSessionOwnerUnverifiedError)
      expect(router.getLegacyAdapters()).toEqual([legacy])
      vi.mocked(legacy.hasRetiredForIdle).mockReturnValue(true)
      await router.discoverLegacySessions()
      expect(router.getLegacyAdapters()).toEqual([])
    } finally {
      router.dispose()
    }
  })

  it('retires empty legacy generations after discovery while keeping generations with live PTYs or relays untouched', async () => {
    const current = createFakeAdapter({ protocolVersion: PROTOCOL_VERSION })
    const emptyLegacy = createFakeAdapter({
      protocolVersion: CLEAN_DISCONNECT_PROTOCOL_VERSION,
      sessions: [],
      liveRelays: 0
    })
    const ptyLegacy = createFakeAdapter({
      protocolVersion: CLEAN_DISCONNECT_PROTOCOL_VERSION,
      sessions: ['pty-legacy-1'],
      liveRelays: 0
    })
    const relayLegacy = createFakeAdapter({
      protocolVersion: CLEAN_DISCONNECT_PROTOCOL_VERSION,
      sessions: [],
      liveRelays: 1
    })

    const router = new DaemonPtyRouter({
      current,
      legacy: [emptyLegacy, ptyLegacy, relayLegacy]
    })

    await router.discoverLegacySessions()
    await flushMicrotasks()

    expect(emptyLegacy.requestIdleRetirementMock).toHaveBeenCalledTimes(1)
    expect(emptyLegacy.disconnectOnlyMock).toHaveBeenCalledTimes(1)
    expect(ptyLegacy.requestIdleRetirementMock).toHaveBeenCalledTimes(0)
    expect(relayLegacy.requestIdleRetirementMock).toHaveBeenCalledTimes(0)
    expect(router.getLegacyAdapters()).toEqual([ptyLegacy, relayLegacy])
    expect(router.getAllAdapters()).toEqual([current, ptyLegacy, relayLegacy])
    router.dispose()
  })

  it('retries legacy retirement after an overlapping spawn completes', async () => {
    const releaseSpawn = Promise.withResolvers<{ id: string; exitedBeforeSpawnReply: boolean }>()
    const current = createFakeAdapter({
      protocolVersion: PROTOCOL_VERSION,
      onSpawn: () => releaseSpawn.promise
    })
    const legacy = createFakeAdapter({
      protocolVersion: CLEAN_DISCONNECT_PROTOCOL_VERSION,
      sessions: ['pty-1'],
      liveRelays: 0
    })

    const router = new DaemonPtyRouter({ current, legacy: [legacy] })
    router.onExit(() => {})
    await router.discoverLegacySessions()

    const spawnPromise = router.spawn({ cwd: '/tmp', cols: 80, rows: 24 })
    await flushMicrotasks()

    // Last legacy PTY exits while a current-generation spawn is still in flight.
    legacy.setSessions([])
    legacy.emitExit({ id: 'pty-1', code: 0 })
    await flushMicrotasks()
    expect(legacy.requestIdleRetirementMock).toHaveBeenCalledTimes(0)

    // Once the spawn finishes, the deferred legacy retirement runs automatically.
    releaseSpawn.resolve({ id: 'pty-new', exitedBeforeSpawnReply: false })
    await spawnPromise
    await flushMicrotasks()
    expect(legacy.requestIdleRetirementMock).toHaveBeenCalledTimes(1)
    expect(legacy.disconnectOnlyMock).toHaveBeenCalledTimes(1)
    expect(router.getLegacyAdapters()).toEqual([])
    router.dispose()
  })

  // Regression guard for #101461 / #101463: the tests below verify drained legacy daemons retry
  // retirement with backoff after transient refusals or inventory errors and stop when inactive/routed.
  it('retries drained legacy daemon retirement after a transient busy refusal or inventory error', async () => {
    vi.useFakeTimers()

    // Case 1: transient inventory error after the last legacy PTY exits retries at 60s and retires.
    const currentError = createFakeAdapter({ protocolVersion: PROTOCOL_VERSION })
    const errorLegacy = createFakeAdapter({
      protocolVersion: CLEAN_DISCONNECT_PROTOCOL_VERSION,
      sessions: ['pty-last'],
      liveRelays: 0
    })
    const errorRouter = new DaemonPtyRouter({ current: currentError, legacy: [errorLegacy] })
    errorRouter.onExit(() => {})
    try {
      await errorRouter.discoverLegacySessions()
      errorLegacy.setSessions([])
      errorLegacy.setInventoryErrorOnce()
      errorLegacy.emitExit({ id: 'pty-last', code: 0 })
      await flushMicrotasks()
      expect(errorLegacy.listSessionsAndRelays).toHaveBeenCalledTimes(1)
      expect(errorLegacy.requestIdleRetirementMock).toHaveBeenCalledTimes(0)

      await vi.advanceTimersByTimeAsync(59_999)
      await flushMicrotasks()
      expect(errorLegacy.listSessionsAndRelays).toHaveBeenCalledTimes(1)

      await vi.advanceTimersByTimeAsync(1)
      await flushMicrotasks()
      expect(errorLegacy.listSessionsAndRelays).toHaveBeenCalledTimes(2)
      expect(errorLegacy.requestIdleRetirementMock).toHaveBeenCalledTimes(1)
      expect(errorLegacy.disconnectOnlyMock).toHaveBeenCalledTimes(1)
      expect(errorRouter.getLegacyAdapters()).toEqual([])
    } finally {
      errorRouter.dispose()
    }

    // Case 2: transient busy refusal backs off 60s -> 120s -> ... capped at 30m, then retires.
    const busyDelays = [60_000, 120_000, 240_000, 480_000, 960_000, 1_800_000, 1_800_000]
    let busyCalls = 0
    const currentBusy = createFakeAdapter({ protocolVersion: PROTOCOL_VERSION })
    const busyLegacy = createFakeAdapter({
      protocolVersion: CLEAN_DISCONNECT_PROTOCOL_VERSION,
      sessions: [],
      liveRelays: 0,
      onRequestIdleRetirement: async () => {
        busyCalls += 1
        return busyCalls <= busyDelays.length
          ? { state: 'busy', liveSessions: 0, admissionReopened: true }
          : { state: 'retiring' }
      }
    })
    const busyRouter = new DaemonPtyRouter({ current: currentBusy, legacy: [busyLegacy] })
    try {
      await busyRouter.discoverLegacySessions()
      await flushMicrotasks()
      expect(busyLegacy.requestIdleRetirementMock).toHaveBeenCalledTimes(1)

      for (const [index, delayMs] of busyDelays.entries()) {
        await vi.advanceTimersByTimeAsync(delayMs - 1)
        await flushMicrotasks()
        expect(busyLegacy.requestIdleRetirementMock).toHaveBeenCalledTimes(index + 1)

        await vi.advanceTimersByTimeAsync(1)
        await flushMicrotasks()
        expect(busyLegacy.requestIdleRetirementMock).toHaveBeenCalledTimes(index + 2)
      }
      expect(busyLegacy.disconnectOnlyMock).toHaveBeenCalledTimes(1)
      expect(busyRouter.getLegacyAdapters()).toEqual([])
    } finally {
      busyRouter.dispose()
    }

    // Case 3: reappearing live session stops rechecking.
    const currentSession = createFakeAdapter({ protocolVersion: PROTOCOL_VERSION })
    const sessionLegacy = createFakeAdapter({
      protocolVersion: CLEAN_DISCONNECT_PROTOCOL_VERSION,
      sessions: [],
      liveRelays: 0,
      retirementResult: { state: 'busy', liveSessions: 0, admissionReopened: true }
    })
    const sessionRouter = new DaemonPtyRouter({
      current: currentSession,
      legacy: [sessionLegacy]
    })
    try {
      await sessionRouter.discoverLegacySessions()
      await flushMicrotasks()
      expect(sessionLegacy.listSessionsAndRelays).toHaveBeenCalledTimes(1)
      expect(sessionLegacy.requestIdleRetirementMock).toHaveBeenCalledTimes(1)

      sessionLegacy.setSessions(['pty-reappeared'])
      await vi.advanceTimersByTimeAsync(60_000)
      await flushMicrotasks()
      expect(sessionLegacy.listSessionsAndRelays).toHaveBeenCalledTimes(2)
      expect(sessionLegacy.requestIdleRetirementMock).toHaveBeenCalledTimes(1)

      sessionLegacy.setSessions([])
      await vi.advanceTimersByTimeAsync(30 * 60_000)
      await flushMicrotasks()
      expect(sessionLegacy.listSessionsAndRelays).toHaveBeenCalledTimes(2)
      expect(sessionLegacy.requestIdleRetirementMock).toHaveBeenCalledTimes(1)
    } finally {
      sessionRouter.dispose()
    }

    // Case 4: unsupported retirement stops rechecking.
    let unsupportedCalls = 0
    const currentUnsupported = createFakeAdapter({ protocolVersion: PROTOCOL_VERSION })
    const unsupportedLegacy = createFakeAdapter({
      protocolVersion: CLEAN_DISCONNECT_PROTOCOL_VERSION,
      sessions: [],
      liveRelays: 0,
      onRequestIdleRetirement: async () => {
        unsupportedCalls += 1
        return unsupportedCalls === 1
          ? { state: 'busy', liveSessions: 0, admissionReopened: true }
          : { state: 'unsupported' }
      }
    })
    const unsupportedRouter = new DaemonPtyRouter({
      current: currentUnsupported,
      legacy: [unsupportedLegacy]
    })
    try {
      await unsupportedRouter.discoverLegacySessions()
      await flushMicrotasks()
      expect(unsupportedLegacy.requestIdleRetirementMock).toHaveBeenCalledTimes(1)

      await vi.advanceTimersByTimeAsync(60_000)
      await flushMicrotasks()
      expect(unsupportedLegacy.requestIdleRetirementMock).toHaveBeenCalledTimes(2)

      await vi.advanceTimersByTimeAsync(30 * 60_000)
      await flushMicrotasks()
      expect(unsupportedLegacy.requestIdleRetirementMock).toHaveBeenCalledTimes(2)
    } finally {
      unsupportedRouter.dispose()
    }
  })

  it('does not re-add forgotten or disposed targets to relayMonitored when an in-flight probe settles', async () => {
    vi.useFakeTimers()

    const cases = ['busy', 'error', 'live-relay'] as const
    const actions = ['forget', 'dispose'] as const

    for (const outcome of cases) {
      for (const action of actions) {
        let active = true
        let eligible = true
        let eligibleCalls = 0
        const release = Promise.withResolvers<void>()
        const target = { id: `${outcome}-${action}` }
        const monitor = new DrainedLegacyRetirementMonitor<typeof target>({
          isActive: () => active,
          isEligible: () => {
            eligibleCalls += 1
            return eligible
          },
          alwaysMonitorRecheck: true,
          listSessionsAndRelays: async () => {
            if (outcome === 'error') {
              await release.promise
              throw new Error('transient inventory error')
            }
            if (outcome === 'live-relay') {
              await release.promise
              return { sessions: [], liveRelays: 1 }
            }
            return { sessions: [], liveRelays: 0 }
          },
          requestIdleRetirement: async () => {
            await release.promise
            return { state: 'busy' }
          },
          onRetired: () => {}
        })

        const checking = monitor.check(target)
        await flushMicrotasks()
        if (action === 'forget') {
          active = false
          monitor.forget(target)
        } else {
          monitor.dispose()
        }
        release.resolve()
        await checking
        await flushMicrotasks()

        expect(vi.getTimerCount()).toBe(0)
        // Public-behavior check: after forget, a later ineligible check must not restart a timer
        // loop; after dispose, check() exits without probing or arming timers.
        active = true
        eligible = false
        const callsBefore = eligibleCalls
        await monitor.check(target)
        expect(eligibleCalls).toBe(action === 'forget' ? callsBefore + 1 : callsBefore)
        await vi.advanceTimersByTimeAsync(30 * 60_000)
        await flushMicrotasks()
        expect(vi.getTimerCount()).toBe(0)
        monitor.dispose()
      }
    }
  })

  it('does not poison relayMonitored when canMonitorRecheck turns false during an in-flight probe', async () => {
    vi.useFakeTimers()

    const outcomes = ['busy', 'unverifiable', 'error', 'live-relay'] as const
    for (const outcome of outcomes) {
      let canMonitor = true
      let eligible = true
      let eligibleCalls = 0
      const release = Promise.withResolvers<void>()
      const target = { id: outcome }
      const monitor = new DrainedLegacyRetirementMonitor<typeof target>({
        isActive: () => true,
        canMonitorRecheck: () => canMonitor,
        isEligible: () => {
          eligibleCalls += 1
          return eligible
        },
        listSessionsAndRelays: async () => {
          if (outcome === 'error') {
            await release.promise
            throw new Error('transient inventory error')
          }
          if (outcome === 'live-relay') {
            await release.promise
            return { sessions: [], liveRelays: 1 }
          }
          return { sessions: [], liveRelays: 0 }
        },
        requestIdleRetirement: async () => {
          await release.promise
          return { state: outcome === 'unverifiable' ? 'unverifiable' : 'busy' }
        },
        onRetired: () => {}
      })

      try {
        const checking = monitor.check(target)
        await flushMicrotasks()
        canMonitor = false
        release.resolve()
        await checking
        await flushMicrotasks()

        expect(vi.getTimerCount()).toBe(0)

        // Later becoming ineligible with canMonitorRecheck true must not start a timer loop.
        canMonitor = true
        eligible = false
        const callsBefore = eligibleCalls
        await monitor.check(target)
        expect(eligibleCalls).toBe(callsBefore + 1)
        await vi.advanceTimersByTimeAsync(30 * 60_000)
        await flushMicrotasks()
        expect(eligibleCalls).toBe(callsBefore + 1)
        expect(vi.getTimerCount()).toBe(0)
      } finally {
        monitor.dispose()
      }
    }
  })

  it('resets retirement backoff delay after a live session reappears', async () => {
    vi.useFakeTimers()

    let sessions: { id: string }[] = []
    let retireCalls = 0
    const target = { id: 'legacy-backoff-reset' }
    const monitor = new DrainedLegacyRetirementMonitor<typeof target>({
      isActive: () => true,
      isEligible: () => true,
      listSessionsAndRelays: async () => ({ sessions, liveRelays: 0 }),
      requestIdleRetirement: async () => {
        retireCalls += 1
        return { state: 'busy' }
      },
      onRetired: () => {}
    })

    try {
      await monitor.check(target)
      expect(retireCalls).toBe(1)

      // Live session appears on the 60s recheck, stopping monitoring and resetting backoff from 120s.
      sessions = [{ id: 's-live' }]
      await vi.advanceTimersByTimeAsync(60_000)
      await flushMicrotasks()
      expect(retireCalls).toBe(1)
      expect(vi.getTimerCount()).toBe(0)

      // When drained again, a fresh busy refusal must retry at 60s rather than 120s.
      sessions = []
      await monitor.check(target)
      expect(retireCalls).toBe(2)
      await vi.advanceTimersByTimeAsync(59_999)
      await flushMicrotasks()
      expect(retireCalls).toBe(2)
      await vi.advanceTimersByTimeAsync(1)
      await flushMicrotasks()
      expect(retireCalls).toBe(3)
    } finally {
      monitor.dispose()
    }
  })

  it('retries drained legacy daemon retirement after a transient unverifiable refusal', async () => {
    vi.useFakeTimers()

    let calls = 0
    const current = createFakeAdapter({ protocolVersion: PROTOCOL_VERSION })
    const legacy = createFakeAdapter({
      protocolVersion: CLEAN_DISCONNECT_PROTOCOL_VERSION,
      sessions: [],
      liveRelays: 0,
      onRequestIdleRetirement: async () => {
        calls += 1
        return calls === 1 ? { state: 'unverifiable' } : { state: 'retiring' }
      }
    })
    const router = new DaemonPtyRouter({ current, legacy: [legacy] })
    try {
      await router.discoverLegacySessions()
      await flushMicrotasks()
      expect(legacy.requestIdleRetirementMock).toHaveBeenCalledTimes(1)
      expect(router.getLegacyAdapters()).toEqual([legacy])

      await vi.advanceTimersByTimeAsync(60_000)
      await flushMicrotasks()
      expect(legacy.requestIdleRetirementMock).toHaveBeenCalledTimes(2)
      expect(legacy.disconnectOnlyMock).toHaveBeenCalledTimes(1)
      expect(router.getLegacyAdapters()).toEqual([])
    } finally {
      router.dispose()
    }
  })
})
