import { EventEmitter } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import {
  clearHostQuitPending,
  markHostQuitPending
} from '../../../startup/quit/host-shutdown-state'
import * as pidIdentity from '../../endpoint/identity/daemon-pid-identity'
import {
  clearDaemonExitRecords,
  takeLastDaemonExit,
  watchLaunchedDaemonExit
} from '../../launch/daemon-exit-record'
import { prepareDaemonReplacement } from '../../launch/daemon-replacement-preflight'
import { DaemonCrashLoopError } from '../../launch/daemon-respawn-throttle'
import {
  DaemonSpawner,
  getDaemonPidPath,
  getDaemonSocketPath,
  getDaemonTokenPath,
  publishDaemonPidFile
} from '../../launch/daemon-spawner'
import * as daemonLifecycleEvent from '../../observability/daemon-lifecycle-event'
import { DaemonServer } from '../../server/daemon-server'
import { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import {
  createCurrentDaemonRespawnHandler,
  noteDaemonIncarnationObservedLive
} from './daemon-current-adapter'
import { LocalPtyProviderChangedError, runCoalescedDaemonRestart } from './daemon-restart-state'
import { teardownRestartTargetIfStillOwned } from './daemon-restart-teardown'

it('tracks freshest raw hello through disconnect for restart teardown and propagates ESRCH absence in preflight', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-raw-hello-m1-'))
  const makeServer = (launchNonce: string) =>
    new DaemonServer({
      socketPath: getDaemonSocketPath(dir),
      tokenPath: getDaemonTokenPath(dir),
      launchNonce,
      spawnSubprocess: () => {
        throw new Error('Unexpected session')
      },
      ptySpawnHealthCheck: async () => {}
    })
  const srvX = makeServer('raw-X')
  const srvA = makeServer('raw-A')
  const srvB = makeServer('raw-B')
  class RawHelloProbeAdapter extends DaemonPtyAdapter {
    async rawHelloOnly(): Promise<void> {
      await this.client.ensureConnected()
    }
    disconnectRaw(): void {
      this.client.disconnect()
    }
    seedActive(ids: string[]): void {
      for (const id of ids) {
        this.activeSessionIds.add(id)
      }
    }
  }
  const adapter = new RawHelloProbeAdapter({
    socketPath: getDaemonSocketPath(dir),
    tokenPath: getDaemonTokenPath(dir)
  })
  try {
    // 1) Cached X -> raw hello to A (cache stays X) -> teardown for A MUST clear A's panes & relays.
    await srvX.start()
    await adapter.establishLifecycleLease()
    const idX = adapter.getLastAuthenticatedDaemonIdentity()!
    adapter.disconnectRaw()
    await srvX.shutdown()
    await srvA.start()
    await adapter.rawHelloOnly()
    const idA = adapter.getDaemonIdentity()!
    expect(adapter.getLastAuthenticatedDaemonIdentity()).toEqual(idX)
    expect(adapter.getLatestObservedDaemonIdentity()).toEqual(idA)
    adapter.seedActive(['pane-a1', 'pane-a2'])
    let relayEnded = 0
    teardownRestartTargetIfStillOwned({
      expectedOwner: idA,
      currentOnly: adapter,
      currentAdapter: adapter,
      primaryRelayHost: null,
      endRelays: () => {
        relayEnded++
      }
    })
    expect(adapter.getActiveSessionIds()).toEqual([])
    expect(relayEnded).toBe(1)

    // 2) Cached A -> raw hello to B then disconnect (connected=null, cache=A) -> delayed teardown for A MUST preserve B.
    await adapter.establishLifecycleLease()
    expect(adapter.getLastAuthenticatedDaemonIdentity()).toEqual(idA)
    adapter.disconnectRaw()
    await srvA.shutdown()
    await srvB.start()
    await adapter.rawHelloOnly()
    const idB = adapter.getDaemonIdentity()!
    adapter.disconnectRaw()
    await srvB.shutdown()
    expect(adapter.getDaemonIdentity()).toBeNull()
    expect(adapter.getLastAuthenticatedDaemonIdentity()).toEqual(idA)
    expect(adapter.getLatestObservedDaemonIdentity()).toEqual(idB)
    adapter.seedActive(['pane-b1'])
    relayEnded = 0
    teardownRestartTargetIfStillOwned({
      expectedOwner: idA,
      currentOnly: adapter,
      currentAdapter: adapter,
      primaryRelayHost: null,
      endRelays: () => {
        relayEnded++
      }
    })
    expect(adapter.getActiveSessionIds()).toEqual(['pane-b1'])
    expect(relayEnded).toBe(0)

    // 3) Real preflight ESRCH on missing-socket restart propagates confirmedAbsentOnly without kill attribution.
    const esrchOwner = { pid: 9_199, startedAtMs: 1, launchNonce: 'preflight-esrch' }
    publishDaemonPidFile(getDaemonPidPath(dir), esrchOwner)
    const inspectSpy = vi
      .spyOn(pidIdentity, 'inspectDaemonProcessIdentity')
      .mockResolvedValue('match')
    const killSpy = vi.spyOn(process, 'kill').mockImplementation((_pid, signal) => {
      if (signal === 'SIGTERM') {
        throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' })
      }
      return true
    })
    const calls: { id: unknown; confirmedAbsentOnly?: boolean }[] = []
    try {
      await prepareDaemonReplacement({
        runtimeDir: dir,
        socketPath: getDaemonSocketPath(dir),
        tokenPath: getDaemonTokenPath(dir),
        entryPath: '/entry',
        recoveryDeadlineMs: Number.MAX_SAFE_INTEGER,
        attributedReason: null,
        initialOwner: esrchOwner,
        restartOwner: esrchOwner,
        adoptionIdentity: null,
        releaseAdoptionClient: () => {},
        takeAdoptionClient: () => null,
        preserveDaemon: async () => {
          throw new Error('unexpected preserve')
        },
        launchNonce: 'next-nonce',
        onIncumbentReplaced: (id, details) => {
          calls.push({ id, confirmedAbsentOnly: details?.confirmedAbsentOnly })
        }
      })
      expect(calls).toEqual([{ id: esrchOwner, confirmedAbsentOnly: true }])
    } finally {
      inspectSpy.mockRestore()
      killSpy.mockRestore()
    }
  } finally {
    adapter.dispose()
    await srvX.shutdown().catch(() => {})
    await srvA.shutdown().catch(() => {})
    await srvB.shutdown().catch(() => {})
    await rm(dir, { recursive: true, force: true })
  }
})

it('preserves eligible uncertain predecessor across restart or throttle and flushes only on abnormal exit', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'orca-uncertain-restart-'))
  const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const trackSpy = vi.spyOn(daemonLifecycleEvent, 'trackDaemonRetired').mockImplementation(() => {})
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
    clearDaemonExitRecords()
    await rm(dir, { recursive: true, force: true })
  }
})
