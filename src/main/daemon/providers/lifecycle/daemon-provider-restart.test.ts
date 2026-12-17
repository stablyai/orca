import type * as endpointAdoption from '../../launch/daemon-endpoint-adoption'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clearHostQuitPending,
  markHostQuitPending
} from '../../../startup/quit/host-shutdown-state'
import { DaemonEndpointOwnershipError } from '../../launch/daemon-endpoint-adoption'
import {
  clearDaemonExitRecords,
  takeLastDaemonExit,
  watchLaunchedDaemonExit
} from '../../launch/daemon-exit-record'
import { DaemonCrashLoopError } from '../../launch/daemon-respawn-throttle'
import { DaemonSpawner } from '../../launch/daemon-spawner'
import * as daemonLifecycleEvent from '../../observability/daemon-lifecycle-event'
import { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import {
  createCurrentDaemonRespawnHandler,
  noteDaemonIncarnationObservedLive,
  reconcilePendingDeathsOnRestartCommit
} from './daemon-current-adapter'
import { restartDaemon } from './daemon-provider-restart'
import { LocalPtyProviderChangedError, runCoalescedDaemonRestart } from './daemon-restart-state'

const sessions = new Set<string>()
const primary = { pid: 101, startedAtMs: 1000, launchNonce: 'primary' }
const relay = { pid: 102, startedAtMs: 2000, launchNonce: 'lazy' }
const confirmed = { confirmedDaemon: primary, confirmedRelay: relay }
let fanoutShouldThrow = false
type MockCleanupOpts = {
  onShutdownRequested?: () => void
  onShutdownAcknowledged?: () => void
  onShutdownAccepted?: () => void
  onTargetStopped?: (info?: { killedRelayCount?: number }) => void
}
const mockPrimaryCleanup = (
  primaryImpl: (opts?: MockCleanupOpts) => Promise<{ cleaned: boolean; killedCount: number }>
) => {
  cleanupDaemonForProtocol.mockImplementation(
    async (targetDir: string, _protocol: number, _owner: unknown, opts?: MockCleanupOpts) =>
      targetDir === '/runtime/relay' ? { cleaned: true, killedCount: 0 } : primaryImpl(opts)
  )
}

let adapterIdentity: typeof primary = primary
let primaryRelayIdentity: typeof primary = primary
const adapter = {
  getDaemonIdentity: () => adapterIdentity,
  getLastAuthenticatedDaemonIdentity: () => adapterIdentity,
  getActiveSessionIds: () => [...sessions],
  fanoutSyntheticExits: () => {
    sessions.clear()
    if (fanoutShouldThrow) {
      throw new Error('pty listener boom')
    }
  },
  disposeSubscriptionsOnly: () => {},
  retireForRestart: () => {}
}
const ensureRunning = vi.fn(async () => {
  throw new Error('stop after cleanup')
})
const cleanupDaemonForProtocol = vi.fn()
const primaryRelayClient = { name: 'primary', getDaemonIdentity: () => primaryRelayIdentity }
const lazyRelayClient = { name: 'lazy', getDaemonIdentity: () => relay }
let connectedRelay: typeof lazyRelayClient | null
const stoppedRelayHosts: unknown[] = []

let activeSpawner: Pick<
  DaemonSpawner,
  'getHandle' | 'resetRespawnWindow' | 'resetHandle' | 'waitForIdleStart' | 'ensureRunning'
> = {
  getHandle: () => ({ launchNonce: primary.launchNonce, shutdown: async () => {} }),
  resetRespawnWindow: () => {},
  resetHandle: () => {},
  waitForIdleStart: async () => {},
  ensureRunning
}

vi.mock('./daemon-provider-state', () => ({
  getDaemonSpawner: () => activeSpawner,
  getDaemonProvider: () => adapter,
  getDaemonLifecycleEpoch: () => 0,
  getFullDaemonShutdownSeq: () => 0,
  getInFlightDaemonProviderInit: () => undefined,
  canStartDeferredDaemonForManualRestart: () => false,
  getProviderRelayHostClient: () => primaryRelayClient,
  replaceDaemonProvider: () => {}
}))
vi.mock('../../../provider-relay/provider-relay-channel', () => ({
  providerRelayChannelBound: () => true,
  providerRelayChannel: (client: unknown) => ({
    hostStopped: () => stoppedRelayHosts.push(client)
  })
}))
vi.mock('../../launch/daemon-launch-paths', () => ({
  getDaemonRuntimeDir: () => '/runtime',
  getDaemonHistoryDir: () => '/history'
}))
vi.mock('../../provider-relay/lazy-relay-daemon-host', () => ({
  relayRuntimeDirFor: (dir: string) => `${dir}/relay`,
  currentLazyRelayClient: () => connectedRelay,
  releaseCurrentLazyRelayClient: () => {
    connectedRelay = null
  }
}))
vi.mock('../../../ipc/pty/provider/listener-lifecycle', () => ({
  unbindLocalProviderListeners: () => {},
  rebindLocalProviderListeners: () => {}
}))
// Stop the restart once its sessions have been ended.
vi.mock('../../launch/daemon-endpoint-adoption', async (importOriginal) => ({
  ...(await importOriginal<typeof endpointAdoption>()),
  assertDaemonEndpointOwner: async () => {}
}))
vi.mock('../../launch/daemon-protocol-cleanup', () => ({
  cleanupDaemonForProtocol: (...args: unknown[]) => cleanupDaemonForProtocol(...args)
}))

describe('daemon restart', () => {
  const dirs: string[] = []

  beforeEach(() => {
    sessions.clear()
    sessions.add('session-1')
    adapterIdentity = primary
    primaryRelayIdentity = primary
    fanoutShouldThrow = false
    stoppedRelayHosts.length = 0
    connectedRelay = lazyRelayClient
    activeSpawner = {
      getHandle: () => ({ launchNonce: primary.launchNonce, shutdown: async () => {} }),
      resetRespawnWindow: () => {},
      resetHandle: () => {},
      waitForIdleStart: async () => {},
      ensureRunning
    }
    vi.clearAllMocks()
    cleanupDaemonForProtocol.mockReset()
    cleanupDaemonForProtocol.mockResolvedValue({ cleaned: true, killedCount: 0 })
  })

  afterEach(() => {
    clearHostQuitPending()
    clearDaemonExitRecords()
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('preserves live sessions if cleanup aborts before dispatching shutdown', async () => {
    cleanupDaemonForProtocol.mockRejectedValueOnce(new Error('Daemon cleanup canceled'))
    await expect(restartDaemon(confirmed)).rejects.toThrow('Daemon cleanup canceled')
    expect([...sessions]).toEqual(['session-1'])
  })

  it('ends the relayed agents of each daemon it stopped, whose relayExit cannot come', async () => {
    cleanupDaemonForProtocol.mockResolvedValue({ cleaned: true, killedCount: 0 })
    await expect(restartDaemon(confirmed)).rejects.toThrow('stop after cleanup')
    expect(stoppedRelayHosts).toHaveLength(2)
    expect(stoppedRelayHosts[0]).toBe(primaryRelayClient)
    expect(stoppedRelayHosts[1]).toBe(lazyRelayClient)
  })

  it('still relaunches the terminal daemon when the relay daemon will not stop', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    cleanupDaemonForProtocol.mockImplementation(async (dir: string) => {
      if (dir === '/runtime/relay') {
        throw new Error('Timed out waiting for daemon self-shutdown')
      }
      return { cleaned: true, killedCount: 0 }
    })
    await expect(restartDaemon(confirmed)).rejects.toThrow('stop after cleanup')
    expect(connectedRelay).toBe(lazyRelayClient)
    // Agents on a relay daemon that may still run are not counted as ended.
    expect(stoppedRelayHosts).toHaveLength(1)
    expect(stoppedRelayHosts[0]).toBe(primaryRelayClient)
    warn.mockRestore()
  })

  it('waits for an in-flight spawner start before destructive work, allows pre-existing stale handles, and records deliberate stops', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-restart-overlap-'))
    dirs.push(dir)
    const freshOwner = { pid: 303, startedAtMs: 3_000, launchNonce: 'concurrent-fresh-B' }
    const enteredWait = Promise.withResolvers<void>()
    const gate = Promise.withResolvers<void>()
    let launchSeq = 0
    const realSpawner = new DaemonSpawner({
      runtimeDir: dir,
      launcher: async () => {
        launchSeq++
        if (launchSeq === 1) {
          return {
            launchNonce: primary.launchNonce,
            observedIdentity: primary,
            shutdown: async () => {}
          }
        }
        await gate.promise
        return {
          launchNonce: freshOwner.launchNonce,
          observedIdentity: freshOwner,
          shutdown: async () => {}
        }
      }
    })
    await realSpawner.ensureRunning()
    const origWait = realSpawner.waitForIdleStart.bind(realSpawner)
    vi.spyOn(realSpawner, 'waitForIdleStart').mockImplementation(async () => {
      enteredWait.resolve()
      await origWait()
    })
    const resetWindowSpy = vi.spyOn(realSpawner, 'resetRespawnWindow')
    activeSpawner = realSpawner

    // Start a concurrent respawn; release gate only AFTER restartDaemon enters waitForIdleStart().
    realSpawner.resetHandle()
    const inFlightRespawn = realSpawner.ensureRunning()
    cleanupDaemonForProtocol.mockResolvedValue({ cleaned: true, killedCount: 0 })

    const restartPromise = restartDaemon(confirmed)
    await enteredWait.promise
    gate.resolve()
    await inFlightRespawn

    await expect(restartPromise).rejects.toBeInstanceOf(DaemonEndpointOwnershipError)
    expect(resetWindowSpy).not.toHaveBeenCalled()
    expect(cleanupDaemonForProtocol).not.toHaveBeenCalled()
    expect(realSpawner.getHandle()?.observedIdentity).toEqual(freshOwner)

    // Pre-existing stale handle A cached while confirmed verified owner is primary: restart must proceed,
    // and primaryCleanup.cleaned=true must mark primary retired even though ensureRunning throws before commit.
    const staleHandle = {
      launchNonce: 'stale-A',
      observedIdentity: { pid: 99, startedAtMs: 500, launchNonce: 'stale-A' },
      shutdown: async () => {}
    }
    const staleSpawner = new DaemonSpawner({
      runtimeDir: dir,
      launcher: async () => {
        if (cleanupDaemonForProtocol.mock.calls.length === 0) {
          return staleHandle
        }
        throw new Error('stop after cleanup')
      }
    })
    await staleSpawner.ensureRunning()
    activeSpawner = staleSpawner
    cleanupDaemonForProtocol.mockImplementation(
      async (
        _dir: string,
        _protocol: number,
        _owner: unknown,
        opts?: { onShutdownAccepted?: () => void }
      ) => {
        opts?.onShutdownAccepted?.()
        return { cleaned: true, killedCount: 0 }
      }
    )
    await expect(restartDaemon(confirmed)).rejects.toThrow('stop after cleanup')
    expect(cleanupDaemonForProtocol).toHaveBeenCalled()

    // After proven deliberate stop failed to relaunch, a subsequent daemon_died retry for primary
    // must NOT treat primary as a crash-death (warn for died_respawn must not fire).
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const postRestartRespawn = createCurrentDaemonRespawnHandler(staleSpawner, () => primary)
      await expect(postRestartRespawn('daemon_died')).rejects.toThrow('stop after cleanup')
      expect(warnSpy).not.toHaveBeenCalled()
    } finally {
      warnSpy.mockRestore()
    }
  })

  it('preserves pending code-139 crash on unacknowledged shutdown cleanup and retires A on proven kill before takeover throw', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-restart-ack-'))
    dirs.push(dir)
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      // 1) Unacknowledged shutdown failure + disappearance: cleaned:true ends sessions/relays
      //    without calling onShutdownAccepted, so primary's real code-139 crash survives to commit.
      const childA = new EventEmitter()
      watchLaunchedDaemonExit(childA, primary)
      const spawner1 = new DaemonSpawner({
        runtimeDir: dir,
        launcher: async () => {
          throw new Error('stop after cleanup')
        }
      })
      activeSpawner = spawner1
      noteDaemonIncarnationObservedLive(spawner1, primary)
      const respawn1 = createCurrentDaemonRespawnHandler(spawner1, () => primary)
      const cleanupGate = Promise.withResolvers<void>()
      mockPrimaryCleanup(async () => {
        await cleanupGate.promise
        // No onShutdownAccepted: unacknowledged disconnect + disappearance.
        return { cleaned: true, killedCount: 0 }
      })
      const restart1 = restartDaemon(confirmed)
      await new Promise<void>((resolve) => setImmediate(resolve))
      childA.emit('exit', 139, null)
      await expect(respawn1('daemon_died')).rejects.toBeInstanceOf(LocalPtyProviderChangedError)
      cleanupGate.resolve()
      await expect(restart1).rejects.toThrow('stop after cleanup')
      expect(stoppedRelayHosts.filter((h) => h === primaryRelayClient)).toHaveLength(1)
      warnSpy.mockClear()
      reconcilePendingDeathsOnRestartCommit(spawner1)
      expect(warnSpy).toHaveBeenCalledTimes(1)
      expect(warnSpy).toHaveBeenCalledWith(
        '[daemon] Daemon process died (pid 101, code 139) — respawning'
      )
      expect(takeLastDaemonExit(undefined, primary)).toBeNull()

      // 2) Concurrent takeover after proven SIGTERM kill: onShutdownAccepted retires A and
      //    onTargetStopped tears down local PTYs/primary relays once BEFORE DaemonEndpointOwnershipError
      //    is thrown, so a later crash of successor B emits 1 death (B only).
      connectedRelay = lazyRelayClient
      sessions.clear()
      sessions.add('session-takeover')
      stoppedRelayHosts.length = 0
      const idB = { pid: 202, startedAtMs: 5_000, launchNonce: 'successor-B' }
      const childB = new EventEmitter()
      watchLaunchedDaemonExit(childB, idB)
      const spawner2 = new DaemonSpawner({
        runtimeDir: dir,
        launcher: async () => {
          throw new Error('relaunch failed')
        }
      })
      activeSpawner = spawner2
      noteDaemonIncarnationObservedLive(spawner2, primary)
      const respawn2 = createCurrentDaemonRespawnHandler(spawner2, () => primary)
      const killGate = Promise.withResolvers<void>()
      mockPrimaryCleanup(async (opts) => {
        await killGate.promise
        opts?.onShutdownAccepted?.()
        opts?.onTargetStopped?.()
        throw new DaemonEndpointOwnershipError('successor claimed endpoint')
      })
      const restart2 = restartDaemon(confirmed)
      await new Promise<void>((resolve) => setImmediate(resolve))
      // Overlapping inventory disconnect queues A while restart is in flight.
      await expect(respawn2('daemon_died')).rejects.toBeInstanceOf(LocalPtyProviderChangedError)
      killGate.resolve()
      await expect(restart2).rejects.toBeInstanceOf(DaemonEndpointOwnershipError)
      expect([...sessions]).toEqual([])
      expect(stoppedRelayHosts).toEqual([primaryRelayClient])

      noteDaemonIncarnationObservedLive(spawner2, idB)
      childB.emit('exit', 139, null)
      warnSpy.mockClear()
      const respawnB = createCurrentDaemonRespawnHandler(spawner2, () => idB)
      await expect(respawnB('daemon_died')).rejects.toThrow('relaunch failed')
      expect(warnSpy).toHaveBeenCalledTimes(1)
      expect(warnSpy).toHaveBeenCalledWith(
        '[daemon] Daemon process died (pid 202, code 139) — respawning'
      )
      expect(takeLastDaemonExit(undefined, idB)).toBeNull()

      // 3a) Real restartDaemon commit after unacknowledged code-139 crash WITHOUT concurrent daemon_died:
      //     emit exit 139 inside the successor launcher (AFTER cleanup/endPrimaryStoppedHost returned) so
      //     reconcilePendingDeathsOnRestartCommit(currentSpawner, expectedOwner) is strictly gated.
      const leaseSpy = vi
        .spyOn(DaemonPtyAdapter.prototype, 'establishLifecycleLease')
        .mockResolvedValue()
      const healthSpy = vi
        .spyOn(DaemonPtyAdapter.prototype, 'assertRestartHealth')
        .mockResolvedValue()
      try {
        connectedRelay = lazyRelayClient
        const childM3 = new EventEmitter()
        watchLaunchedDaemonExit(childM3, primary)
        const spawnerM3 = new DaemonSpawner({
          runtimeDir: dir,
          launcher: async (_s, _t, _p, launchNonce) => {
            childM3.emit('exit', 139, null)
            return {
              launchNonce: launchNonce ?? 'commit-fresh-B',
              observedIdentity: {
                pid: 309,
                startedAtMs: 6_000,
                launchNonce: launchNonce ?? 'commit-fresh-B'
              },
              shutdown: async () => {}
            }
          }
        })
        activeSpawner = spawnerM3
        mockPrimaryCleanup(async () => ({ cleaned: true, killedCount: 0 }))
        warnSpy.mockClear()
        const commitRes = await restartDaemon(confirmed)
        expect(commitRes.status).toBe('restarted')
        expect(warnSpy).toHaveBeenCalledWith(
          '[daemon] Daemon process died (pid 101, code 139) — respawning'
        )
        expect(takeLastDaemonExit(undefined, primary)).toBeNull()
      } finally {
        leaseSpy.mockRestore()
        healthSpy.mockRestore()
      }

      // 3b) Unacknowledged code-139 crash during listSessions (before shutdown, no onTargetStopped) OR
      //     after onTargetStopped during failed relaunch, WITHOUT concurrent daemon_died:
      //     finally completes one-time stopped-host teardown (M4) and queues exact unretired expectedOwner
      //     so B's later crash emits BOTH A and B.
      for (const failMode of ['before-shutdown', 'during-relaunch'] as const) {
        connectedRelay = lazyRelayClient
        sessions.clear()
        sessions.add('pane-m4-1')
        sessions.add('pane-m4-2')
        stoppedRelayHosts.length = 0
        const childFailA = new EventEmitter()
        watchLaunchedDaemonExit(childFailA, primary)
        const failIdB = {
          pid: failMode === 'before-shutdown' ? 212 : 213,
          startedAtMs: 7_000,
          launchNonce: `fail-B-${failMode}`
        }
        const childFailB = new EventEmitter()
        watchLaunchedDaemonExit(childFailB, failIdB)
        const spawnerFail = new DaemonSpawner({
          runtimeDir: dir,
          launcher: async () => {
            if (failMode === 'during-relaunch') {
              childFailA.emit('exit', 139, null)
            }
            throw new Error('relaunch failed')
          }
        })
        activeSpawner = spawnerFail
        mockPrimaryCleanup(async (opts) => {
          if (failMode === 'before-shutdown') {
            childFailA.emit('exit', 139, null)
            throw new DaemonEndpointOwnershipError('disconnected during listSessions')
          }
          opts?.onTargetStopped?.()
          return { cleaned: true, killedCount: 0 }
        })
        await expect(restartDaemon(confirmed)).rejects.toThrow()
        expect([...sessions]).toEqual([])
        expect(stoppedRelayHosts.filter((h) => h === primaryRelayClient)).toHaveLength(1)
        noteDaemonIncarnationObservedLive(spawnerFail, failIdB)
        childFailB.emit('exit', 139, null)
        warnSpy.mockClear()
        const respawnFail = createCurrentDaemonRespawnHandler(spawnerFail, () => failIdB)
        await expect(respawnFail('daemon_died')).rejects.toThrow('relaunch failed')
        expect(warnSpy).toHaveBeenCalledWith(
          '[daemon] Daemon process died (pid 101, code 139) — respawning'
        )
        expect(warnSpy).toHaveBeenCalledWith(
          `[daemon] Daemon process died (pid ${failIdB.pid}, code 139) — respawning`
        )
        expect(takeLastDaemonExit(undefined, primary)).toBeNull()
        expect(takeLastDaemonExit(undefined, failIdB)).toBeNull()
      }

      // 3d) Round 30 L1/L2 & M1/M2:
      //     - Acknowledged timeout with overlapping disconnect BEFORE late abnormal exit consumes the exit with 0 deaths (L1/L2).
      //     - Unacked EPIPE + live survival clears dispatch so a later unrelated code-0 death IS reported (M1).
      //     - Fresh A hello while restart is in flight preserves unacked dispatch so late code 0 emits 0 deaths (M2).
      const ackTimeoutSpawner = new DaemonSpawner({
        runtimeDir: dir,
        launcher: async () => {
          throw new Error('post-timeout fail')
        }
      })
      activeSpawner = ackTimeoutSpawner
      connectedRelay = lazyRelayClient
      const childAckLate = new EventEmitter()
      watchLaunchedDaemonExit(childAckLate, primary)
      noteDaemonIncarnationObservedLive(ackTimeoutSpawner, primary)
      const ackRespawn = createCurrentDaemonRespawnHandler(ackTimeoutSpawner, () => primary)
      const ackGate = Promise.withResolvers<void>()
      mockPrimaryCleanup(async (opts) => {
        opts?.onShutdownRequested?.()
        opts?.onShutdownAcknowledged?.()
        await ackGate.promise
        throw new Error('Timed out waiting for daemon self-shutdown')
      })
      const ackRestart = restartDaemon(confirmed)
      await new Promise<void>((resolve) => setImmediate(resolve))
      // Overlapping inventory disconnect arrives BEFORE A's late exit (L1).
      await expect(ackRespawn('daemon_died')).rejects.toBeInstanceOf(LocalPtyProviderChangedError)
      ackGate.resolve()
      await expect(ackRestart).rejects.toThrow('Timed out waiting for daemon self-shutdown')
      // Abnormal exit (code 139) strictly gates onShutdownAcknowledged (L2) and must be consumed on next recovery (L1).
      childAckLate.emit('exit', 139, null)
      warnSpy.mockClear()
      await expect(ackRespawn('daemon_died')).rejects.toThrow('post-timeout fail')
      expect(warnSpy).not.toHaveBeenCalled()
      expect(takeLastDaemonExit(undefined, primary)).toBeNull()

      // M1: Unacknowledged EPIPE + live survival clears dispatch so a later unrelated code-0 death IS reported.
      const m1SurviveSpawner = new DaemonSpawner({
        runtimeDir: dir,
        launcher: async () => {
          throw new Error('later fail')
        }
      })
      activeSpawner = m1SurviveSpawner
      connectedRelay = lazyRelayClient
      const childSurvive = new EventEmitter()
      watchLaunchedDaemonExit(childSurvive, primary)
      noteDaemonIncarnationObservedLive(m1SurviveSpawner, primary)
      mockPrimaryCleanup(async (opts) => {
        opts?.onShutdownRequested?.()
        throw new Error('EPIPE live timeout')
      })
      await expect(restartDaemon(confirmed)).rejects.toThrow('EPIPE live timeout')
      childSurvive.emit('exit', 0, null)
      warnSpy.mockClear()
      const surviveRespawn = createCurrentDaemonRespawnHandler(m1SurviveSpawner, () => primary)
      await expect(surviveRespawn('daemon_died')).rejects.toThrow('later fail')
      expect(warnSpy).toHaveBeenCalledWith(
        '[daemon] Daemon process died (pid 101, code 0) — respawning'
      )

      const lateCleanLeaseSpy = vi
        .spyOn(DaemonPtyAdapter.prototype, 'establishLifecycleLease')
        .mockResolvedValue()
      const lateCleanHealthSpy = vi
        .spyOn(DaemonPtyAdapter.prototype, 'assertRestartHealth')
        .mockResolvedValue()
      try {
        connectedRelay = lazyRelayClient
        const childLate0 = new EventEmitter()
        watchLaunchedDaemonExit(childLate0, primary)
        const lateCleanSpawner = new DaemonSpawner({
          runtimeDir: dir,
          launcher: async (_s, _t, _p, launchNonce) => {
            childLate0.emit('exit', 0, null)
            return {
              launchNonce: launchNonce ?? 'late-clean-B',
              observedIdentity: {
                pid: 319,
                startedAtMs: 8_000,
                launchNonce: launchNonce ?? 'late-clean-B'
              },
              shutdown: async () => {}
            }
          }
        })
        activeSpawner = lateCleanSpawner
        noteDaemonIncarnationObservedLive(lateCleanSpawner, primary)
        const lateCleanRespawn = createCurrentDaemonRespawnHandler(lateCleanSpawner, () => primary)
        const lateCleanGate = Promise.withResolvers<void>()
        mockPrimaryCleanup(async (opts) => {
          opts?.onShutdownRequested?.()
          await lateCleanGate.promise
          return { cleaned: true, killedCount: 0 }
        })
        const lateCleanRestart = restartDaemon(confirmed)
        await new Promise<void>((resolve) => setImmediate(resolve))
        // M2: Fresh A hello while restart is still in flight must NOT erase pendingRestartStops.
        noteDaemonIncarnationObservedLive(lateCleanSpawner, primary)
        await expect(lateCleanRespawn('daemon_died')).rejects.toBeInstanceOf(
          LocalPtyProviderChangedError
        )
        warnSpy.mockClear()
        lateCleanGate.resolve()
        expect((await lateCleanRestart).status).toBe('restarted')
        expect(warnSpy.mock.calls.filter(([m]) => String(m).includes('— respawning'))).toEqual([])
        expect(takeLastDaemonExit(undefined, primary)).toBeNull()

        // 3e) Round 30 L3: Exercise real restartDaemon production caller of noteDaemonIncarnationLeasedAtInit:
        //     fresh leased initA crashes with 139 during establishLifecycleLease while initB answers first hello,
        //     then initB later crashes -> emits BOTH initA and initB and consumes both exit records.
        connectedRelay = lazyRelayClient
        let initAIdentity!: { pid: number; startedAtMs: number; launchNonce: string }
        const initB = { pid: 612, startedAtMs: 9_000, launchNonce: 'init-lease-B' }
        const cInitA = new EventEmitter()
        const cInitB = new EventEmitter()
        watchLaunchedDaemonExit(cInitB, initB)
        let initLaunchCount = 0
        const initSpawner = new DaemonSpawner({
          runtimeDir: dir,
          launcher: async (_s, _t, _p, launchNonce) => {
            initLaunchCount++
            if (initLaunchCount === 1) {
              initAIdentity = {
                pid: 611,
                startedAtMs: 8_500,
                launchNonce: launchNonce ?? 'init-lease-A'
              }
              watchLaunchedDaemonExit(cInitA, initAIdentity)
              return {
                launchNonce: initAIdentity.launchNonce,
                observedIdentity: initAIdentity,
                shutdown: async () => {}
              }
            }
            throw new Error('init respawn failed')
          }
        })
        activeSpawner = initSpawner
        mockPrimaryCleanup(async (opts) => {
          opts?.onShutdownAccepted?.()
          return { cleaned: true, killedCount: 0 }
        })
        lateCleanLeaseSpy.mockImplementationOnce(async () => {
          cInitA.emit('exit', 139, null)
          noteDaemonIncarnationObservedLive(initSpawner, initB)
        })
        lateCleanHealthSpy.mockRejectedValueOnce(new Error('restart health mismatch'))
        await expect(restartDaemon(confirmed)).rejects.toThrow('restart health mismatch')
        cInitB.emit('exit', 139, null)
        warnSpy.mockClear()
        const initRespawn = createCurrentDaemonRespawnHandler(initSpawner, () => initB)
        await expect(initRespawn('daemon_died')).rejects.toThrow('init respawn failed')
        expect(warnSpy).toHaveBeenCalledWith(
          '[daemon] Daemon process died (pid 611, code 139) — respawning'
        )
        expect(warnSpy).toHaveBeenCalledWith(
          '[daemon] Daemon process died (pid 612, code 139) — respawning'
        )
        expect(takeLastDaemonExit(undefined, initAIdentity)).toBeNull()
        expect(takeLastDaemonExit(undefined, initB)).toBeNull()
      } finally {
        lateCleanLeaseSpy.mockRestore()
        lateCleanHealthSpy.mockRestore()
      }

      // 4) L2: Throwing PTY exit listener during takeover teardown must NOT skip relay hostStopped
      //    and must NOT mask DaemonEndpointOwnershipError.
      connectedRelay = lazyRelayClient
      sessions.clear()
      sessions.add('session-l2')
      stoppedRelayHosts.length = 0
      fanoutShouldThrow = true
      activeSpawner = spawner2
      mockPrimaryCleanup(async (opts) => {
        opts?.onShutdownAccepted?.()
        opts?.onTargetStopped?.()
        throw new DaemonEndpointOwnershipError('successor claimed endpoint')
      })
      await expect(restartDaemon(confirmed)).rejects.toBeInstanceOf(DaemonEndpointOwnershipError)
      expect(stoppedRelayHosts).toEqual([primaryRelayClient])

      // 5) Round 31 M1, M3, L1:
      //    M1: ensureRunning onIncumbentReplaced retires primary & runs teardown on missing-socket kill.
      connectedRelay = lazyRelayClient
      sessions.clear()
      sessions.add('pane-m1')
      stoppedRelayHosts.length = 0
      const m1Spawner = new DaemonSpawner({
        runtimeDir: dir,
        launcher: async (_s, _t, _p, _n, _sig, _o, _c, _r, onIncumbentReplaced) => {
          onIncumbentReplaced?.(primary)
          throw new Error('m1 launch failed')
        }
      })
      activeSpawner = m1Spawner
      noteDaemonIncarnationObservedLive(m1Spawner, primary)
      mockPrimaryCleanup(async () => ({ cleaned: false, killedCount: 0 }))
      await expect(restartDaemon(confirmed)).rejects.toThrow('m1 launch failed')
      expect([...sessions]).toEqual([])
      expect(stoppedRelayHosts).toContain(primaryRelayClient)
      warnSpy.mockClear()
      await expect(
        createCurrentDaemonRespawnHandler(m1Spawner, () => primary)('daemon_died')
      ).rejects.toThrow('m1 launch failed')
      expect(warnSpy).not.toHaveBeenCalled()

      //    M3: delayed onTargetStopped skips teardown when adapter + relay client reauthenticated to B.
      connectedRelay = lazyRelayClient
      sessions.clear()
      sessions.add('pane-on-B')
      stoppedRelayHosts.length = 0
      const succB = { pid: 777, startedAtMs: 9_999, launchNonce: 'reauth-B' }
      activeSpawner = spawner2
      mockPrimaryCleanup(async (opts) => {
        adapterIdentity = succB
        primaryRelayIdentity = succB
        opts?.onTargetStopped?.()
        throw new DaemonEndpointOwnershipError('B took over')
      })
      await expect(restartDaemon(confirmed)).rejects.toBeInstanceOf(DaemonEndpointOwnershipError)
      expect([...sessions]).toEqual(['pane-on-B'])
      expect(stoppedRelayHosts).toEqual([])
      adapterIdentity = primary
      primaryRelayIdentity = primary

      //    L1: confirmed relay stop + takeover releases lazyRelayClient, notifies hostStopped, counts 2 relays.
      const l1Lease = vi
        .spyOn(DaemonPtyAdapter.prototype, 'establishLifecycleLease')
        .mockResolvedValue()
      const l1Health = vi
        .spyOn(DaemonPtyAdapter.prototype, 'assertRestartHealth')
        .mockResolvedValue()
      try {
        connectedRelay = lazyRelayClient
        sessions.clear()
        stoppedRelayHosts.length = 0
        const l1Spawner = new DaemonSpawner({
          runtimeDir: dir,
          launcher: async (_s, _t, _p, launchNonce) => ({
            launchNonce: launchNonce ?? 'l1-fresh',
            observedIdentity: {
              pid: 788,
              startedAtMs: 10_000,
              launchNonce: launchNonce ?? 'l1-fresh'
            },
            shutdown: async () => {}
          })
        })
        activeSpawner = l1Spawner
        cleanupDaemonForProtocol.mockImplementation(
          async (
            targetDir: string,
            _p: number,
            _o: unknown,
            opts?: {
              onShutdownAccepted?: () => void
              onTargetStopped?: (info?: { killedRelayCount?: number }) => void
            }
          ) => {
            if (targetDir === '/runtime/relay') {
              opts?.onTargetStopped?.({ killedRelayCount: 2 })
              throw new DaemonEndpointOwnershipError('relay successor took over')
            }
            opts?.onShutdownAccepted?.()
            opts?.onTargetStopped?.({ killedRelayCount: 0 })
            return { cleaned: true, killedCount: 0, killedRelayCount: 0 }
          }
        )
        expect(await restartDaemon(confirmed)).toEqual({ status: 'stale', killedCount: 2 })
        expect(connectedRelay).toBeNull()
        expect(stoppedRelayHosts).toContain(lazyRelayClient)
      } finally {
        l1Lease.mockRestore()
        l1Health.mockRestore()
      }
    } finally {
      adapterIdentity = primary
      primaryRelayIdentity = primary
      fanoutShouldThrow = false
      warnSpy.mockRestore()
    }
  })

  it('preserves eligible uncertain predecessor across restart or throttle and flushes only on abnormal exit', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-uncertain-restart-'))
    dirs.push(dir)
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const trackSpy = vi
      .spyOn(daemonLifecycleEvent, 'trackDaemonRetired')
      .mockImplementation(() => {})
    try {
      for (const timing of ['before', 'after', 'alive'] as const) {
        const idA = { pid: 401, startedAtMs: 1_000, launchNonce: `r24-A-${timing}` }
        const idB = { pid: 402, startedAtMs: 2_000, launchNonce: `r24-B-${timing}` }
        const childB = new EventEmitter()
        watchLaunchedDaemonExit(childB, idB)
        let step = 0
        let spawner!: DaemonSpawner
        spawner = new DaemonSpawner({
          runtimeDir: dir,
          launcher: async (_s, _t, _p, _n, _sig, _o, _c, _r, onIncumbentReplaced) => {
            step++
            if (step === 1) {
              return {
                launchNonce: idA.launchNonce,
                observedIdentity: idA,
                shutdown: async () => {}
              }
            }
            onIncumbentReplaced?.(idA)
            noteDaemonIncarnationObservedLive(spawner, idB)
            throw new Error('adoption lease failed for B')
          }
        })
        await spawner.ensureRunning()
        const respawn = createCurrentDaemonRespawnHandler(spawner, () => idB)
        await expect(respawn('stale_bundle')).rejects.toThrow('adoption lease failed for B')
        warnSpy.mockClear()
        trackSpy.mockClear()

        const gate = Promise.withResolvers<void>()
        const relayRestart = runCoalescedDaemonRestart({ relayOnly: true }, async () => {
          await gate.promise
          return { status: 'confirmation-required', killedCount: 0, adopted: idB }
        })
        if (timing === 'before') {
          childB.emit('exit', 139, null)
        }
        await expect(respawn('daemon_died')).rejects.toBeInstanceOf(LocalPtyProviderChangedError)
        if (timing === 'after') {
          childB.emit('exit', 139, null)
        }
        expect(trackSpy).not.toHaveBeenCalled()
        warnSpy.mockClear()
        gate.resolve()
        await relayRestart
        await new Promise<void>((resolve) => setImmediate(resolve))

        if (timing === 'alive') {
          expect(trackSpy).not.toHaveBeenCalled()
          expect(warnSpy).not.toHaveBeenCalled()
        } else {
          expect(trackSpy.mock.calls).toEqual([['died_respawn']])
          expect(warnSpy).toHaveBeenCalledWith(
            '[daemon] Daemon process died (pid 402, code 139) — respawning'
          )
          expect(takeLastDaemonExit(undefined, idB)).toBeNull()
        }
      }

      // Throttled retry followed by code-139 exit before quit veto must flush B and consume exit 139.
      const idTA = { pid: 501, startedAtMs: 1_000, launchNonce: 'r24-throttle-A' }
      const idTB = { pid: 502, startedAtMs: 2_000, launchNonce: 'r24-throttle-B' }
      const childTB = new EventEmitter()
      watchLaunchedDaemonExit(childTB, idTB)
      let tStep = 0
      let tSpawner!: DaemonSpawner
      tSpawner = new DaemonSpawner({
        runtimeDir: dir,
        launcher: async (_s, _t, _p, _n, _sig, _o, _c, _r, onIncumbentReplaced) => {
          tStep++
          if (tStep === 1) {
            return {
              launchNonce: idTA.launchNonce,
              observedIdentity: idTA,
              shutdown: async () => {}
            }
          }
          if (tStep === 2) {
            onIncumbentReplaced?.(idTA)
            noteDaemonIncarnationObservedLive(tSpawner, idTB)
            throw new Error('adoption lease failed for TB')
          }
          throw new DaemonCrashLoopError({
            allowed: false,
            reason: 'crash_loop',
            attemptsInWindow: 5,
            retryAfterMs: 60_000
          })
        }
      })
      await tSpawner.ensureRunning()
      const tRespawn = createCurrentDaemonRespawnHandler(tSpawner, () => idTB)
      await expect(tRespawn('stale_bundle')).rejects.toThrow('adoption lease failed for TB')
      warnSpy.mockClear()
      trackSpy.mockClear()

      markHostQuitPending()
      await expect(tRespawn('daemon_died')).rejects.toBeInstanceOf(DaemonCrashLoopError)
      childTB.emit('exit', 139, null)
      expect(trackSpy).not.toHaveBeenCalled()
      warnSpy.mockClear()
      clearHostQuitPending()
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(trackSpy.mock.calls).toEqual([['died_respawn']])
      expect(warnSpy).toHaveBeenCalledWith(
        '[daemon] Daemon process died (pid 502, code 139) — respawning'
      )
      expect(takeLastDaemonExit(undefined, idTB)).toBeNull()
    } finally {
      trackSpy.mockRestore()
      warnSpy.mockRestore()
    }
  })
})
