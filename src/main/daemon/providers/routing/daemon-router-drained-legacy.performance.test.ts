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
import type { DaemonIdleRetirementResult } from '../adapter/daemon-pty-runtime-state'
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

  it('retires a legacy generation once its last PTY exits and no relays remain', async () => {
    const current = createFakeAdapter({ protocolVersion: PROTOCOL_VERSION })
    const legacy = createFakeAdapter({
      protocolVersion: CLEAN_DISCONNECT_PROTOCOL_VERSION,
      sessions: ['pty-a', 'pty-b'],
      liveRelays: 0
    })

    const router = new DaemonPtyRouter({ current, legacy: [legacy] })
    router.onExit(() => {})
    await router.discoverLegacySessions()
    await flushMicrotasks()

    expect(legacy.requestIdleRetirementMock).toHaveBeenCalledTimes(0)
    expect(router.getLegacyAdapters()).toEqual([legacy])

    // First PTY exits: one PTY still remains, so legacy daemon must stay mounted and unfenced.
    legacy.setSessions(['pty-b'])
    legacy.emitExit({ id: 'pty-a', code: 0 })
    await flushMicrotasks()
    expect(legacy.requestIdleRetirementMock).toHaveBeenCalledTimes(0)
    expect(router.getLegacyAdapters()).toEqual([legacy])

    // Last PTY exits: legacy daemon is now drained and retires cleanly.
    legacy.setSessions([])
    legacy.emitExit({ id: 'pty-b', code: 0 })
    await flushMicrotasks()
    expect(legacy.requestIdleRetirementMock).toHaveBeenCalledTimes(1)
    expect(legacy.disconnectOnlyMock).toHaveBeenCalledTimes(1)
    expect(router.getLegacyAdapters()).toEqual([])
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

  it('keeps rescheduling relay-only rechecks across closed admission and transient inventory errors until retired', async () => {
    vi.useFakeTimers()
    const current = createFakeAdapter({ protocolVersion: PROTOCOL_VERSION })
    const relayLegacy = createFakeAdapter({
      protocolVersion: CLEAN_DISCONNECT_PROTOCOL_VERSION,
      sessions: [],
      liveRelays: 1
    })

    const router = new DaemonPtyRouter({ current, legacy: [relayLegacy] })
    await router.discoverLegacySessions()
    await flushMicrotasks()

    expect(relayLegacy.requestIdleRetirementMock).toHaveBeenCalledTimes(0)
    expect(router.getLegacyAdapters()).toEqual([relayLegacy])

    // First recheck fires while router-wide retirement admission is temporarily closed.
    router.retirement.admissionClosed = true
    await vi.advanceTimersByTimeAsync(60_000)
    expect(relayLegacy.requestIdleRetirementMock).toHaveBeenCalledTimes(0)

    // Admission reopens, then the next recheck (backed off to 2 min) hits a transient inventory failure: chain survives.
    router.retirement.admissionClosed = false
    relayLegacy.setInventoryErrorOnce()
    await vi.advanceTimersByTimeAsync(120_000)
    expect(relayLegacy.requestIdleRetirementMock).toHaveBeenCalledTimes(0)

    // Relay ends: the next recheck (4 min) retires and removes the legacy daemon; none fires before it.
    relayLegacy.setLiveRelays(0)
    await vi.advanceTimersByTimeAsync(239_000)
    expect(relayLegacy.requestIdleRetirementMock).toHaveBeenCalledTimes(0)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(relayLegacy.requestIdleRetirementMock).toHaveBeenCalledTimes(1)
    expect(relayLegacy.disconnectOnlyMock).toHaveBeenCalledTimes(1)
    expect(router.getLegacyAdapters()).toEqual([])
    router.dispose()
  })

  it('backs relay-only rechecks off to a 30 min cap while a relay stays live', async () => {
    vi.useFakeTimers()
    const current = createFakeAdapter({ protocolVersion: PROTOCOL_VERSION })
    const relayLegacy = createFakeAdapter({
      protocolVersion: CLEAN_DISCONNECT_PROTOCOL_VERSION,
      sessions: [],
      liveRelays: 1
    })
    const router = new DaemonPtyRouter({ current, legacy: [relayLegacy] })
    await router.discoverLegacySessions()
    await flushMicrotasks()
    const inventory = vi.mocked(relayLegacy.listSessionsAndRelays)
    inventory.mockClear()
    // 1, 2, 4, 8, 16 then every 30 min: 5 + 46 reads in 24 h, not one a minute.
    await vi.advanceTimersByTimeAsync(24 * 60 * 60_000)
    expect(inventory.mock.calls.length).toBeLessThanOrEqual(51)
    expect(inventory.mock.calls.length).toBeGreaterThan(40)
    router.dispose()
  })

  it('drops a legacy generation whose in-flight retirement completes across restart handoff', async () => {
    const releaseRetirement = Promise.withResolvers<DaemonIdleRetirementResult>()
    const oldCurrent = createFakeAdapter({ protocolVersion: PROTOCOL_VERSION })
    const newCurrent = createFakeAdapter({ protocolVersion: PROTOCOL_VERSION })
    const legacy = createFakeAdapter({
      protocolVersion: CLEAN_DISCONNECT_PROTOCOL_VERSION,
      sessions: [],
      liveRelays: 0,
      onRequestIdleRetirement: () => releaseRetirement.promise
    })

    const oldRouter = new DaemonPtyRouter({ current: oldCurrent, legacy: [legacy] })
    await oldRouter.discoverLegacySessions()
    await flushMicrotasks()
    expect(legacy.requestIdleRetirementMock).toHaveBeenCalledTimes(1)

    // Snapshot legacy adapters before retirement settles, then dispose oldRouter for restart handoff.
    const handedOff = [...oldRouter.getLegacyAdapters()]
    oldRouter.disposeRouterOnly()

    // In-flight retirement finishes during the restart's async lease wait.
    releaseRetirement.resolve({ state: 'retiring' })
    await flushMicrotasks()
    expect(legacy.hasRetiredForIdle()).toBe(true)
    expect(legacy.disconnectOnlyMock).toHaveBeenCalledTimes(1)

    // Restart constructs the new router with the snapshotted array and discovers routes.
    legacy.listProcessesMock.mockClear()
    const newRouter = new DaemonPtyRouter({ current: newCurrent, legacy: handedOff })
    await newRouter.discoverLegacySessions()

    expect(newRouter.getLegacyAdapters()).toEqual([])
    expect(legacy.listProcessesMock).not.toHaveBeenCalled()
    newRouter.dispose()
  })

  it('does not schedule periodic rechecks when a primary legacy daemon with an empty inventory refuses retirement as busy', async () => {
    vi.useFakeTimers()
    const current = createFakeAdapter({ protocolVersion: PROTOCOL_VERSION })
    const busyLegacy = createFakeAdapter({
      protocolVersion: CLEAN_DISCONNECT_PROTOCOL_VERSION,
      sessions: [],
      liveRelays: 0,
      retirementResult: { state: 'busy', liveSessions: 0, admissionReopened: true }
    })

    const router = new DaemonPtyRouter({ current, legacy: [busyLegacy] })
    await router.discoverLegacySessions()
    await flushMicrotasks()
    expect(busyLegacy.requestIdleRetirementMock).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(4 * 60 * 60_000)
    expect(busyLegacy.requestIdleRetirementMock).toHaveBeenCalledTimes(1)
    expect(router.getLegacyAdapters()).toEqual([busyLegacy])
    router.dispose()
  })
})
