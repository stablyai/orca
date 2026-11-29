// Upgrade accumulation fix: DaemonPtyRouter previously kept authenticated sockets open to every
// discovered legacy terminal-host daemon even after it had 0 live PTYs and 0 live chat relays,
// preventing the legacy daemon's idle retirement from ever firing across upgrades.
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CLEAN_DISCONNECT_PROTOCOL_VERSION,
  PROTOCOL_VERSION
} from '../../protocol/daemon-protocol-version'
import type { DaemonPtyRouterExitEvent } from '../../protocol/daemon-pty-router-events'
import type { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import type { DaemonIdleRetirementResult } from '../adapter/daemon-pty-runtime-state'
import { DaemonPtyRouter } from './daemon-pty-router'

type FakeLegacyAdapter = DaemonPtyAdapter & {
  emitExit: (event: DaemonPtyRouterExitEvent) => void
  setSessions: (ids: string[]) => void
  setLiveRelays: (count: number) => void
  requestIdleRetirementMock: ReturnType<typeof vi.fn<() => Promise<DaemonIdleRetirementResult>>>
  disconnectOnlyMock: ReturnType<typeof vi.fn<() => Promise<void>>>
}

function createFakeAdapter(options: {
  protocolVersion: number
  sessions?: string[]
  liveRelays?: number
  retirementResult?: DaemonIdleRetirementResult
  onSpawn?: () => Promise<{ id: string; exitedBeforeSpawnReply?: boolean }>
}): FakeLegacyAdapter {
  let sessions = [...(options.sessions ?? [])]
  let liveRelays = options.liveRelays ?? 0
  const exitListeners = new Set<(event: DaemonPtyRouterExitEvent) => void>()
  const requestIdleRetirementMock = vi.fn<() => Promise<DaemonIdleRetirementResult>>(async () => {
    if (options.retirementResult) {
      return options.retirementResult
    }
    return sessions.length === 0 && liveRelays === 0
      ? { state: 'retiring' }
      : { state: 'busy', liveSessions: sessions.length + liveRelays, admissionReopened: true }
  })
  const disconnectOnlyMock = vi.fn<() => Promise<void>>(async () => {})

  const adapter = {
    protocolVersion: options.protocolVersion,
    spawn: vi.fn(async () =>
      options.onSpawn ? options.onSpawn() : { id: 'pty-new', exitedBeforeSpawnReply: false }
    ),
    listProcesses: vi.fn(async () =>
      sessions.map((id) => ({
        id,
        worktreeId: 'wt-1',
        pid: 100,
        cwd: '/tmp',
        cols: 80,
        rows: 24,
        isAlive: true
      }))
    ),
    listSessionsAndRelays: vi.fn(async () => ({
      sessions: sessions.map((id) => ({ id, isAlive: true })),
      liveRelays
    })),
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
})

describe('DaemonPtyRouter drained legacy daemon retirement contract', () => {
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

  it('retires a relay-only legacy generation on its bounded recheck after its last relay ends', async () => {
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

    // Relay is still live on the first recheck: stays mounted and unfenced.
    await vi.advanceTimersByTimeAsync(60_000)
    expect(relayLegacy.requestIdleRetirementMock).toHaveBeenCalledTimes(0)
    expect(router.getLegacyAdapters()).toEqual([relayLegacy])

    // Relay ends: the next bounded recheck retires and removes the legacy daemon.
    relayLegacy.setLiveRelays(0)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(relayLegacy.requestIdleRetirementMock).toHaveBeenCalledTimes(1)
    expect(relayLegacy.disconnectOnlyMock).toHaveBeenCalledTimes(1)
    expect(router.getLegacyAdapters()).toEqual([])
    router.dispose()
  })

  it('does not retire a legacy generation when router disposal hands it off during restart', async () => {
    const current = createFakeAdapter({ protocolVersion: PROTOCOL_VERSION })
    const legacy = createFakeAdapter({
      protocolVersion: CLEAN_DISCONNECT_PROTOCOL_VERSION,
      sessions: ['pty-1'],
      liveRelays: 0
    })
    const router = new DaemonPtyRouter({ current, legacy: [legacy] })
    router.onExit(() => {})
    await router.discoverLegacySessions()

    router.disposeRouterOnly()
    legacy.setSessions([])
    legacy.emitExit({ id: 'pty-1', code: 0 })
    await flushMicrotasks()

    expect(legacy.requestIdleRetirementMock).toHaveBeenCalledTimes(0)
    expect(legacy.disconnectOnlyMock).toHaveBeenCalledTimes(0)
    expect(router.getLegacyAdapters()).toEqual([legacy])
  })
})
