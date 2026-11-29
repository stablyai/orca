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
  reconcileResult: { alive: string[]; killed: string[] }
  listProcessesMock: ReturnType<typeof vi.fn>
  requestIdleRetirementMock: ReturnType<typeof vi.fn<() => Promise<DaemonIdleRetirementResult>>>
  disconnectOnlyMock: ReturnType<typeof vi.fn<() => Promise<void>>>
  shutdownMock: ReturnType<typeof vi.fn<IPtyProvider['shutdown']>>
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
  const reconcileResult: { alive: string[]; killed: string[] } = { alive: [], killed: [] }

  const adapter = {
    protocolVersion: options.protocolVersion,
    spawn: vi.fn(async (opts: PtySpawnOptions) =>
      options.onSpawn
        ? options.onSpawn()
        : { id: opts.sessionId ?? 'pty-new', exitedBeforeSpawnReply: false }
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
    hasPty: vi.fn((id: string) => sessions.includes(id)),
    reconcileOnStartup: vi.fn(async () => ({ ...reconcileResult })),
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
    reconcileResult,
    listProcessesMock,
    requestIdleRetirementMock,
    disconnectOnlyMock,
    shutdownMock,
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
    expect(provider.getAllAdapters()).toEqual([current, ptyLegacy, relayLegacy])
    provider.dispose()
  })

  it('retires a legacy generation once its last PTY exits and no relays remain', async () => {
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

    legacy.setSessions(['pty-b'])
    legacy.emitExit({ id: 'pty-a', code: 0 })
    await flushMicrotasks()
    expect(legacy.requestIdleRetirementMock).toHaveBeenCalledTimes(0)
    expect(provider.getLegacyAdapters()).toEqual([legacy])

    legacy.setSessions([])
    legacy.emitExit({ id: 'pty-b', code: 0 })
    await flushMicrotasks()
    expect(legacy.requestIdleRetirementMock).toHaveBeenCalledTimes(1)
    expect(legacy.disconnectOnlyMock).toHaveBeenCalledTimes(1)
    expect(provider.getLegacyAdapters()).toEqual([])
    provider.dispose()
  })

  it('retires a legacy generation when shutdown removes its last non-kept session and preserves kept sessions', async () => {
    const current = createFakeAdapter({ protocolVersion: PROTOCOL_VERSION })
    const legacy = createFakeAdapter({
      protocolVersion: CLEAN_DISCONNECT_PROTOCOL_VERSION,
      sessions: ['pty-1'],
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

    await provider.shutdown('pty-1', { keepHistory: true })
    await flushMicrotasks()
    expect(legacy.requestIdleRetirementMock).toHaveBeenCalledTimes(0)

    await provider.shutdown('pty-1', { immediate: true })
    await flushMicrotasks()
    expect(legacy.shutdownMock).toHaveBeenCalledWith('pty-1', { immediate: true })
    expect(legacy.requestIdleRetirementMock).toHaveBeenCalledTimes(1)
    expect(legacy.disconnectOnlyMock).toHaveBeenCalledTimes(1)
    expect(provider.getLegacyAdapters()).toEqual([])
    provider.dispose()
  })

  it('retries legacy retirement after an overlapping spawn completes', async () => {
    const releaseSpawn = Promise.withResolvers<PtySpawnResult>()
    const current = createFakeAdapter({ protocolVersion: PROTOCOL_VERSION })
    const legacy = createFakeAdapter({
      protocolVersion: CLEAN_DISCONNECT_PROTOCOL_VERSION,
      sessions: ['pty-1'],
      liveRelays: 0
    })
    const provider = new DegradedDaemonPtyProvider({
      current,
      legacy: [legacy],
      fallback: createFakeFallback(() => releaseSpawn.promise)
    })

    await provider.discoverDaemonSessions()
    const spawnPromise = provider.spawn({ cwd: '/tmp', cols: 80, rows: 24 })
    await flushMicrotasks()

    legacy.setSessions([])
    legacy.emitExit({ id: 'pty-1', code: 0 })
    await flushMicrotasks()
    expect(legacy.requestIdleRetirementMock).toHaveBeenCalledTimes(0)

    releaseSpawn.resolve({ id: 'local-new' })
    await spawnPromise
    await flushMicrotasks()
    expect(legacy.requestIdleRetirementMock).toHaveBeenCalledTimes(1)
    expect(legacy.disconnectOnlyMock).toHaveBeenCalledTimes(1)
    expect(provider.getLegacyAdapters()).toEqual([])
    provider.dispose()
  })

  it('retires a legacy generation drained during reconcileOnStartup and drops pre-retired adapters', async () => {
    const current = createFakeAdapter({ protocolVersion: PROTOCOL_VERSION })
    const alreadyRetired = createFakeAdapter({
      protocolVersion: CLEAN_DISCONNECT_PROTOCOL_VERSION,
      alreadyRetired: true
    })
    const reconciledLegacy = createFakeAdapter({
      protocolVersion: CLEAN_DISCONNECT_PROTOCOL_VERSION,
      sessions: ['pty-orphan'],
      liveRelays: 0
    })
    reconciledLegacy.reconcileResult.killed.push('pty-orphan')

    const provider = new DegradedDaemonPtyProvider({
      current,
      legacy: [alreadyRetired, reconciledLegacy],
      fallback: createFakeFallback()
    })

    expect(provider.getLegacyAdapters()).toEqual([reconciledLegacy])
    await provider.discoverDaemonSessions()
    await flushMicrotasks()
    expect(reconciledLegacy.requestIdleRetirementMock).toHaveBeenCalledTimes(0)

    reconciledLegacy.setSessions([])
    await provider.reconcileOnStartup(new Set())
    await flushMicrotasks()
    expect(reconciledLegacy.requestIdleRetirementMock).toHaveBeenCalledTimes(1)
    expect(reconciledLegacy.disconnectOnlyMock).toHaveBeenCalledTimes(1)
    expect(provider.getLegacyAdapters()).toEqual([])
    provider.dispose()
  })

  it('reschedules relay-only rechecks until relays drain and clears timers on disposeProviderOnly', async () => {
    vi.useFakeTimers()
    const current = createFakeAdapter({ protocolVersion: PROTOCOL_VERSION })
    const relayLegacy = createFakeAdapter({
      protocolVersion: CLEAN_DISCONNECT_PROTOCOL_VERSION,
      sessions: [],
      liveRelays: 1
    })
    const disposedLegacy = createFakeAdapter({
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

    relayLegacy.setInventoryErrorOnce()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(relayLegacy.requestIdleRetirementMock).toHaveBeenCalledTimes(0)

    relayLegacy.setLiveRelays(0)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(relayLegacy.requestIdleRetirementMock).toHaveBeenCalledTimes(1)
    expect(provider.getLegacyAdapters()).toEqual([])
    provider.dispose()

    const disposedProvider = new DegradedDaemonPtyProvider({
      current,
      legacy: [disposedLegacy],
      fallback: createFakeFallback()
    })
    await disposedProvider.discoverDaemonSessions()
    await flushMicrotasks()
    disposedProvider.disposeProviderOnly()
    disposedLegacy.setLiveRelays(0)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(disposedLegacy.requestIdleRetirementMock).toHaveBeenCalledTimes(0)

    const disconnectedLegacy = createFakeAdapter({
      protocolVersion: CLEAN_DISCONNECT_PROTOCOL_VERSION,
      sessions: [],
      liveRelays: 1
    })
    const disconnectedProvider = new DegradedDaemonPtyProvider({
      current,
      legacy: [disconnectedLegacy],
      fallback: createFakeFallback()
    })
    await disconnectedProvider.discoverDaemonSessions()
    await flushMicrotasks()
    await disconnectedProvider.disconnectOnly()
    disconnectedLegacy.setLiveRelays(0)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(disconnectedLegacy.requestIdleRetirementMock).toHaveBeenCalledTimes(0)
  })

  it('reconciles every remaining daemon when an earlier legacy adapter drains and drops mid-loop', async () => {
    const current = createFakeAdapter({ protocolVersion: PROTOCOL_VERSION })
    const legacyA = createFakeAdapter({
      protocolVersion: CLEAN_DISCONNECT_PROTOCOL_VERSION,
      sessions: ['pty-a'],
      liveRelays: 0
    })
    const legacyB = createFakeAdapter({
      protocolVersion: CLEAN_DISCONNECT_PROTOCOL_VERSION,
      sessions: ['pty-b'],
      liveRelays: 0
    })
    legacyB.reconcileResult.alive.push('pty-b')

    const provider = new DegradedDaemonPtyProvider({
      current,
      legacy: [legacyA, legacyB],
      fallback: createFakeFallback()
    })
    await provider.discoverDaemonSessions()
    await flushMicrotasks()

    legacyA.reconcileOnStartup = vi.fn(async () => {
      legacyA.setSessions([])
      legacyA.emitExit({ id: 'pty-a', code: 0 })
      await flushMicrotasks()
      return { alive: [], killed: ['pty-a'] }
    })

    const reconciled = await provider.reconcileOnStartup(new Set(['wt-1']))
    expect(legacyB.reconcileOnStartup).toHaveBeenCalledTimes(1)
    expect(reconciled).toEqual({ alive: ['pty-b'], killed: ['pty-a'] })
    expect(provider.getLegacyAdapters()).toEqual([legacyB])
    provider.dispose()
  })

  it('invokes each tracked onReplay unsubscribe exactly once on dispose or manual unsubscribe', () => {
    const currentReplayUnsubs: ReturnType<typeof vi.fn>[] = []
    const legacyReplayUnsubs: ReturnType<typeof vi.fn>[] = []
    const fallbackReplayUnsubs: ReturnType<typeof vi.fn>[] = []

    const current = createFakeAdapter({ protocolVersion: PROTOCOL_VERSION })
    current.onReplay = vi.fn(() => {
      const unsub = vi.fn()
      currentReplayUnsubs.push(unsub)
      return unsub
    })
    const legacy = createFakeAdapter({
      protocolVersion: CLEAN_DISCONNECT_PROTOCOL_VERSION,
      sessions: ['pty-1'],
      liveRelays: 0
    })
    legacy.onReplay = vi.fn(() => {
      const unsub = vi.fn()
      legacyReplayUnsubs.push(unsub)
      return unsub
    })
    const fallback = createFakeFallback()
    fallback.onReplay = vi.fn(() => {
      const unsub = vi.fn()
      fallbackReplayUnsubs.push(unsub)
      return unsub
    })

    const provider = new DegradedDaemonPtyProvider({
      current,
      legacy: [legacy],
      fallback
    })

    const unsub1 = provider.onReplay(() => {})
    const unsub2 = provider.onReplay(() => {})

    unsub2()
    expect(currentReplayUnsubs[1]).toHaveBeenCalledTimes(1)
    expect(legacyReplayUnsubs[1]).toHaveBeenCalledTimes(1)
    expect(fallbackReplayUnsubs[1]).toHaveBeenCalledTimes(1)
    expect(currentReplayUnsubs[0]).toHaveBeenCalledTimes(0)

    provider.dispose()
    expect(currentReplayUnsubs[0]).toHaveBeenCalledTimes(1)
    expect(legacyReplayUnsubs[0]).toHaveBeenCalledTimes(1)
    expect(fallbackReplayUnsubs[0]).toHaveBeenCalledTimes(1)
    expect(currentReplayUnsubs[1]).toHaveBeenCalledTimes(1)
    expect(legacyReplayUnsubs[1]).toHaveBeenCalledTimes(1)
    expect(fallbackReplayUnsubs[1]).toHaveBeenCalledTimes(1)

    unsub1()
    expect(currentReplayUnsubs[0]).toHaveBeenCalledTimes(1)
    expect(legacyReplayUnsubs[0]).toHaveBeenCalledTimes(1)
    expect(fallbackReplayUnsubs[0]).toHaveBeenCalledTimes(1)
  })
})
