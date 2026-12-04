import { afterEach, describe, expect, it, vi } from 'vitest'
import type { IPtyProvider, PtySpawnOptions } from '../../../providers/pty/provider-contract'
import type { PtySpawnResult } from '../../../providers/pty/spawn-result'
import {
  CLEAN_DISCONNECT_PROTOCOL_VERSION,
  PROTOCOL_VERSION
} from '../../protocol/daemon-protocol-version'
import type { DaemonPtyRouterExitEvent } from '../../protocol/daemon-pty-router-events'
import type { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import type { DaemonIdleRetirementResult } from '../adapter/daemon-pty-runtime-state'
import { DegradedDaemonPtyProvider } from './degraded-daemon-pty-provider'

type FakeDaemonAdapter = DaemonPtyAdapter & {
  emitExit: (event: DaemonPtyRouterExitEvent) => void
  setSessions: (ids: string[]) => void
  setLiveRelays: (count: number) => void
  setInventoryErrorOnce: () => void
  setReconcileHandler: (
    handler: (validWorktreeIds: Set<string>) => Promise<{ alive: string[]; killed: string[] }>
  ) => void
  requestIdleRetirementMock: ReturnType<typeof vi.fn<() => Promise<DaemonIdleRetirementResult>>>
  disconnectOnlyMock: ReturnType<typeof vi.fn<() => Promise<void>>>
  unsubscribeExitMock: ReturnType<typeof vi.fn>
}

function createFakeAdapter(options: {
  protocolVersion: number
  sessions?: string[]
  liveRelays?: number
  alreadyRetired?: boolean
  onRequestIdleRetirement?: () => Promise<DaemonIdleRetirementResult>
  onSpawn?: () => Promise<PtySpawnResult>
}): FakeDaemonAdapter {
  let sessions = [...(options.sessions ?? [])]
  let liveRelays = options.liveRelays ?? 0
  let retiredForIdle = options.alreadyRetired ?? false
  let failNextInventory = false
  let reconcileHandler:
    | ((validWorktreeIds: Set<string>) => Promise<{ alive: string[]; killed: string[] }>)
    | null = null
  const exitListeners = new Set<(event: DaemonPtyRouterExitEvent) => void>()
  const unsubscribeExitMock = vi.fn()
  const requestIdleRetirementMock = vi.fn<() => Promise<DaemonIdleRetirementResult>>(async () => {
    const result: DaemonIdleRetirementResult = options.onRequestIdleRetirement
      ? await options.onRequestIdleRetirement()
      : sessions.length === 0 && liveRelays === 0
        ? { state: 'retiring' }
        : { state: 'busy', liveSessions: sessions.length + liveRelays, admissionReopened: true }
    if (result.state === 'retiring') {
      retiredForIdle = true
    }
    return result
  })
  const disconnectOnlyMock = vi.fn<() => Promise<void>>(async () => {})
  const shutdownMock = vi.fn<IPtyProvider['shutdown']>(async (id, opts) => {
    if (!opts.keepHistory) {
      sessions = sessions.filter((candidate) => candidate !== id)
    }
  })

  const adapter = {
    protocolVersion: options.protocolVersion,
    spawn: vi.fn(async (opts: PtySpawnOptions) =>
      options.onSpawn ? options.onSpawn() : { id: opts.sessionId ?? 'pty-new' }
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
    hasPty: vi.fn((id: string) => sessions.includes(id)),
    reconcileOnStartup: vi.fn(async (validWorktreeIds: Set<string>) =>
      reconcileHandler ? reconcileHandler(validWorktreeIds) : { alive: [], killed: [] }
    ),
    hasRetiredForIdle: vi.fn(() => retiredForIdle),
    requestIdleRetirement: requestIdleRetirementMock,
    releaseIdleRetirementFence: vi.fn(),
    shutdown: shutdownMock,
    disconnectOnly: disconnectOnlyMock,
    dispose: vi.fn(),
    onData: vi.fn(() => () => {}),
    onBackgroundStreamEvent: vi.fn(() => () => {}),
    onWriteUnavailable: vi.fn(() => () => {}),
    onReplay: vi.fn(() => () => {}),
    onExit: vi.fn((listener: (event: DaemonPtyRouterExitEvent) => void) => {
      exitListeners.add(listener)
      return () => {
        unsubscribeExitMock()
        exitListeners.delete(listener)
      }
    }),
    onDaemonIdentityChanged: vi.fn(() => () => {}),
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
    setReconcileHandler: (
      handler: (validWorktreeIds: Set<string>) => Promise<{ alive: string[]; killed: string[] }>
    ) => {
      reconcileHandler = handler
    },
    requestIdleRetirementMock,
    disconnectOnlyMock,
    unsubscribeExitMock
  }

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double implementing the adapter surface exercised by DegradedDaemonPtyProvider.
  return adapter as unknown as FakeDaemonAdapter
}

function createFakeFallback(onSpawn?: () => Promise<PtySpawnResult>): IPtyProvider {
  const fallback = {
    spawn: vi.fn(async (opts: PtySpawnOptions) =>
      onSpawn ? onSpawn() : { id: opts.sessionId ?? 'local-1' }
    ),
    attach: vi.fn(async () => ({ id: 'local-1' })),
    hasPty: vi.fn(() => false),
    write: vi.fn(),
    resize: vi.fn(),
    shutdown: vi.fn(async () => {}),
    sendSignal: vi.fn(async () => {}),
    getCwd: vi.fn(async () => '/tmp'),
    getInitialCwd: vi.fn(async () => '/tmp'),
    clearBuffer: vi.fn(async () => {}),
    resetInputModes: vi.fn(async () => {}),
    acknowledgeDataEvent: vi.fn(),
    hasChildProcesses: vi.fn(async () => false),
    getForegroundProcess: vi.fn(async () => null),
    serialize: vi.fn(async () => '{}'),
    revive: vi.fn(async () => {}),
    listProcesses: vi.fn(async () => []),
    getDefaultShell: vi.fn(async () => '/bin/zsh'),
    getProfiles: vi.fn(async () => []),
    onData: vi.fn(() => () => {}),
    onReplay: vi.fn(() => () => {}),
    onExit: vi.fn(() => () => {})
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double implementing IPtyProvider fallback surface.
  return fallback as unknown as IPtyProvider
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 8; i += 1) {
    await Promise.resolve()
  }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('DegradedDaemonPtyProvider drained legacy daemon retirement', () => {
  it('retires empty legacy generations after discovery while keeping live PTY, relay, and current adapters untouched', async () => {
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

    const provider = new DegradedDaemonPtyProvider({
      current,
      legacy: [emptyLegacy, ptyLegacy, relayLegacy],
      fallback: createFakeFallback()
    })

    await provider.discoverDaemonSessions()
    await flushMicrotasks()

    expect(emptyLegacy.requestIdleRetirementMock).toHaveBeenCalledTimes(1)
    expect(emptyLegacy.disconnectOnlyMock).toHaveBeenCalledTimes(1)
    expect(emptyLegacy.unsubscribeExitMock).toHaveBeenCalledTimes(1)
    expect(current.requestIdleRetirementMock).toHaveBeenCalledTimes(0)
    expect(ptyLegacy.requestIdleRetirementMock).toHaveBeenCalledTimes(0)
    expect(relayLegacy.requestIdleRetirementMock).toHaveBeenCalledTimes(0)
    expect(provider.getLegacyAdapters()).toEqual([ptyLegacy, relayLegacy])
    provider.dispose()
  })

  it('retires a legacy generation once its last PTY exits or is shut down without keepHistory', async () => {
    const current = createFakeAdapter({ protocolVersion: PROTOCOL_VERSION })
    const legacy = createFakeAdapter({
      protocolVersion: CLEAN_DISCONNECT_PROTOCOL_VERSION,
      sessions: ['pty-a', 'pty-b'],
      liveRelays: 0
    })
    const provider = new DegradedDaemonPtyProvider({
      current,
      legacy: [legacy],
      fallback: createFakeFallback()
    })

    await provider.discoverDaemonSessions()
    await flushMicrotasks()
    expect(legacy.requestIdleRetirementMock).toHaveBeenCalledTimes(0)

    // Kept shutdown must not retire the legacy daemon.
    await provider.shutdown('pty-a', { keepHistory: true })
    await flushMicrotasks()
    expect(legacy.requestIdleRetirementMock).toHaveBeenCalledTimes(0)

    // Exit of pty-a leaves pty-b live.
    legacy.setSessions(['pty-b'])
    legacy.emitExit({ id: 'pty-a', code: 0 })
    await flushMicrotasks()
    expect(legacy.requestIdleRetirementMock).toHaveBeenCalledTimes(0)

    // Non-kept shutdown of the last session retires the legacy daemon.
    await provider.shutdown('pty-b', { keepHistory: false })
    await flushMicrotasks()
    expect(legacy.requestIdleRetirementMock).toHaveBeenCalledTimes(1)
    expect(legacy.disconnectOnlyMock).toHaveBeenCalledTimes(1)
    expect(provider.getLegacyAdapters()).toEqual([])
    provider.dispose()
  })

  it('sweeps a relay-only legacy daemon after a transient inventory error when the relay ends with no exit event', async () => {
    vi.useFakeTimers()
    const current = createFakeAdapter({ protocolVersion: PROTOCOL_VERSION })
    const relayLegacy = createFakeAdapter({
      protocolVersion: CLEAN_DISCONNECT_PROTOCOL_VERSION,
      sessions: [],
      liveRelays: 1
    })
    const provider = new DegradedDaemonPtyProvider({
      current,
      legacy: [relayLegacy],
      fallback: createFakeFallback()
    })

    await provider.discoverDaemonSessions()
    await flushMicrotasks()
    expect(relayLegacy.requestIdleRetirementMock).toHaveBeenCalledTimes(0)

    // First sweep hits a transient inventory failure; backoff chain survives.
    relayLegacy.setInventoryErrorOnce()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(relayLegacy.requestIdleRetirementMock).toHaveBeenCalledTimes(0)

    // Relay ends without emitting any PTY exit event; backed-off sweep retires it at +120s.
    relayLegacy.setLiveRelays(0)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(relayLegacy.requestIdleRetirementMock).toHaveBeenCalledTimes(1)
    expect(relayLegacy.disconnectOnlyMock).toHaveBeenCalledTimes(1)
    expect(provider.getLegacyAdapters()).toEqual([])
    provider.dispose()
  })

  it('keeps a busy legacy daemon, then sweeps a missed PTY exit even if the first retirement reply is lost', async () => {
    vi.useFakeTimers()
    let loseReply = true
    const current = createFakeAdapter({ protocolVersion: PROTOCOL_VERSION })
    const legacy = createFakeAdapter({
      protocolVersion: CLEAN_DISCONNECT_PROTOCOL_VERSION,
      sessions: ['pty-old'],
      onRequestIdleRetirement: async () => {
        if (loseReply) {
          loseReply = false
          return { state: 'unverifiable' }
        }
        return { state: 'retiring' }
      }
    })
    const provider = new DegradedDaemonPtyProvider({
      current,
      legacy: [legacy],
      fallback: createFakeFallback()
    })
    legacy.setInventoryErrorOnce()
    await provider.discoverDaemonSessions()
    await flushMicrotasks()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(legacy.requestIdleRetirementMock).not.toHaveBeenCalled()
    expect(provider.getLegacyAdapters()).toEqual([legacy])

    legacy.setSessions([])
    await vi.advanceTimersByTimeAsync(120_000)
    expect(legacy.requestIdleRetirementMock).toHaveBeenCalledTimes(1)
    expect(provider.getLegacyAdapters()).toEqual([legacy])
    await vi.advanceTimersByTimeAsync(240_000)
    expect(provider.getLegacyAdapters()).toEqual([])
    provider.dispose()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('defers legacy retirement while a spawn is in flight and runs it once the spawn completes', async () => {
    const releaseSpawn = Promise.withResolvers<PtySpawnResult>()
    const current = createFakeAdapter({
      protocolVersion: PROTOCOL_VERSION,
      onSpawn: () => releaseSpawn.promise
    })
    const legacy = createFakeAdapter({
      protocolVersion: CLEAN_DISCONNECT_PROTOCOL_VERSION,
      sessions: ['pty-old'],
      liveRelays: 0
    })
    const provider = new DegradedDaemonPtyProvider({
      current,
      legacy: [legacy],
      fallback: createFakeFallback(() => releaseSpawn.promise)
    })

    await provider.discoverDaemonSessions()
    await flushMicrotasks()

    const pendingSpawn = provider.spawn({
      cwd: '/tmp',
      worktreeId: 'wt-1',
      cols: 80,
      rows: 24
    })
    legacy.setSessions([])
    legacy.emitExit({ id: 'pty-old', code: 0 })
    await flushMicrotasks()
    expect(legacy.requestIdleRetirementMock).toHaveBeenCalledTimes(0)

    releaseSpawn.resolve({ id: 'pty-new' })
    await pendingSpawn
    await flushMicrotasks()

    expect(legacy.requestIdleRetirementMock).toHaveBeenCalledTimes(1)
    expect(legacy.disconnectOnlyMock).toHaveBeenCalledTimes(1)
    expect(provider.getLegacyAdapters()).toEqual([])
    provider.dispose()
  })

  it('does not route a session to a legacy adapter that retired during reconcileOnStartup and closes sockets cleanly if disposed mid-retirement', async () => {
    const releaseReconcile = Promise.withResolvers<{ alive: string[]; killed: string[] }>()
    const releaseRetirement = Promise.withResolvers<DaemonIdleRetirementResult>()
    const current = createFakeAdapter({ protocolVersion: PROTOCOL_VERSION })
    const racingLegacy = createFakeAdapter({
      protocolVersion: CLEAN_DISCONNECT_PROTOCOL_VERSION,
      sessions: ['pty-race'],
      liveRelays: 0
    })
    const disposingLegacy = createFakeAdapter({
      protocolVersion: CLEAN_DISCONNECT_PROTOCOL_VERSION,
      sessions: [],
      liveRelays: 0,
      onRequestIdleRetirement: () => releaseRetirement.promise
    })
    racingLegacy.setReconcileHandler(() => releaseReconcile.promise)

    const provider = new DegradedDaemonPtyProvider({
      current,
      legacy: [racingLegacy, disposingLegacy],
      fallback: createFakeFallback()
    })

    await provider.discoverDaemonSessions()
    await flushMicrotasks()
    expect(disposingLegacy.requestIdleRetirementMock).toHaveBeenCalledTimes(1)

    const reconcilePromise = provider.reconcileOnStartup(new Set(['wt-1']))
    // Legacy daemon drains and retires while reconcileOnStartup is awaiting its response.
    racingLegacy.setSessions([])
    racingLegacy.emitExit({ id: 'pty-race', code: 0 })
    await flushMicrotasks()
    expect(provider.getLegacyAdapters()).not.toContain(racingLegacy)

    // Stale reconcile reply arrives after retirement: must not re-route pty-race to racingLegacy.
    releaseReconcile.resolve({ alive: ['pty-race'], killed: [] })
    await reconcilePromise
    expect(provider.hasPty('pty-race')).toBe(false)

    // Dispose while disposingLegacy's retirement RPC is still in flight; late resolve still disconnects.
    provider.disposeProviderOnly()
    releaseRetirement.resolve({ state: 'retiring' })
    await flushMicrotasks()
    expect(disposingLegacy.disconnectOnlyMock).toHaveBeenCalledTimes(1)
  })
})
