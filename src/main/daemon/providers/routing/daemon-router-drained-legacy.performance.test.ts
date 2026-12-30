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
import {
  beginProviderRelaySpawn,
  providerRelayStartsCovered,
  trackManagedProviderRelayOwnership
} from '../../../provider-relay/provider-relay-ownership'
import * as windowsProcesses from '../../../windows/windows-process-table'
import { LegacyDaemonExitProof, WindowsDaemonExitProof } from './daemon-legacy-exit-proof'
import { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import type { DaemonIdleRetirementResult } from '../adapter/daemon-pty-adapter-options'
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

  it('rechecks a lost legacy reply even when current refused the cohort', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    vi.useFakeTimers()
    const current = createFakeAdapter({
      protocolVersion: PROTOCOL_VERSION,
      retirementResult: { state: 'busy', liveSessions: 1 }
    })
    const birth = vi.spyOn(windowsProcesses, 'readWindowsProcessCreationTime').mockReturnValue(100)
    const legacy = new DaemonPtyAdapter({ socketPath: 'legacy', tokenPath: 'unused' })
    const owner = { pid: 42, startedAtMs: 1, launchNonce: 'older' }
    const proof = legacy.windowsExitProof!
    proof.observeControl(owner)
    proof.authenticated(owner)
    const primary = new WindowsDaemonExitProof()
    const currentOwner = { ...owner, pid: 41, launchNonce: 'primary' }
    primary.observeControl(currentOwner)
    primary.authenticated(currentOwner)
    Object.assign(current, { windowsExitProof: primary })
    const client = legacy.getProviderRelayClient()!
    vi.spyOn(client, 'getDaemonIdentity').mockReturnValue(owner)
    const connect = vi.spyOn(client, 'ensureConnected').mockResolvedValue(undefined)
    let busy = false
    let attempts = 0
    vi.spyOn(client, 'request').mockImplementation(async (type) => {
      if (type === 'listSessions') {
        return { sessions: busy ? [{ sessionId: 'saved', isAlive: true }] : [], liveRelays: 0 }
      }
      if (type === 'shutdownIfIdle') {
        attempts++
      }
      throw new Error('reply lost')
    })
    const router = new DaemonPtyRouter({ current, legacy: [legacy] })
    const untrack = trackManagedProviderRelayOwnership()
    try {
      const inventory = legacy.listSessionsAndRelays
      vi.spyOn(legacy, 'listSessionsAndRelays').mockImplementationOnce(async () => {
        birth.mockReturnValueOnce(101)
        proof.observeControl(owner)
        proof.authenticated(owner)
        return inventory()
      })
      await expect(router.requestIdleRetirement()).resolves.toEqual({ state: 'unverifiable' })
      router.releaseIdleRetirementFence()
      expect(attempts).toBe(0)
      proof.observeControl(owner)
      proof.authenticated(owner)
      const exits = new LegacyDaemonExitProof()
      birth.mockClear()
      for (let pane = 0; pane < 100; pane++) {
        expect(exits.hasExited(legacy)).toBe(false)
      }
      expect(birth).toHaveBeenCalledTimes(1)
      await expect(router.requestIdleRetirement()).resolves.toMatchObject({ state: 'busy' })
      router.releaseIdleRetirementFence()
      expect(legacy.isIdleRetirementAdmissionClosed()).toBe(true)
      busy = true
      await vi.advanceTimersByTimeAsync(60_000)
      expect(legacy.isIdleRetirementAdmissionClosed()).toBe(false)
      busy = false
      beginProviderRelaySpawn(owner.launchNonce)(true)
      beginProviderRelaySpawn('unrelated')(true)
      await expect(router.requestIdleRetirement()).resolves.toMatchObject({ state: 'busy' })
      router.releaseIdleRetirementFence()
      connect.mockRejectedValue(
        Object.assign(new Error('pipe gone'), { syscall: 'connect', code: 'ENOENT' })
      )
      await vi.advanceTimersByTimeAsync(120_000)
      expect(router.getLegacyAdapters()).toEqual([legacy])
      expect(providerRelayStartsCovered(new Set(['unrelated']))).toBe(false)
      birth.mockReturnValue(200)
      await vi.advanceTimersByTimeAsync(240_000)
      expect(router.getLegacyAdapters()).toEqual([])
      expect(providerRelayStartsCovered(new Set(['unrelated']))).toBe(true)
      expect(providerRelayStartsCovered(new Set())).toBe(false)
      expect(attempts).toBe(2)
    } finally {
      untrack()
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
})
