import type * as endpointAdoption from '../../launch/daemon-endpoint-adoption'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DaemonEndpointOwnershipError } from '../../launch/daemon-endpoint-adoption'
import { DaemonSpawner } from '../../launch/daemon-spawner'
import { createCurrentDaemonRespawnHandler } from './daemon-current-adapter'
import { restartDaemon } from './daemon-provider-restart'

const sessions = new Set<string>()
const primary = { pid: 101, startedAtMs: 1000, launchNonce: 'primary' }
const relay = { pid: 102, startedAtMs: 2000, launchNonce: 'lazy' }
const confirmed = { confirmedDaemon: primary, confirmedRelay: relay }
const adapter = {
  getDaemonIdentity: () => primary,
  getActiveSessionIds: () => [...sessions],
  fanoutSyntheticExits: () => sessions.clear()
}
const ensureRunning = vi.fn(async () => {
  throw new Error('stop after cleanup')
})
const cleanupDaemonForProtocol = vi.fn()
const primaryRelayClient = { name: 'primary' }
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
  })

  afterEach(() => {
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
    cleanupDaemonForProtocol.mockResolvedValue({ cleaned: true, killedCount: 0 })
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
})
