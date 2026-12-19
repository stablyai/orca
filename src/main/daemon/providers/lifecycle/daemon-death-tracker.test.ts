import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const trackMock = vi.hoisted(() => vi.fn())
vi.mock('../../../telemetry/client', () => ({
  track: trackMock
}))

import {
  acquireHostUninstallValidationFence,
  clearHostQuitPending,
  markHostQuitPending
} from '../../../startup/quit/host-shutdown-state'
import {
  clearDaemonExitRecords,
  takeLastDaemonExit,
  watchLaunchedDaemonExit
} from '../../launch/daemon-exit-record'
import { cleanupDaemonForProtocol } from '../../launch/daemon-protocol-cleanup'
import { createPreservedDaemonHandle } from '../../launch/daemon-preserved-handle'
import { prepareDaemonReplacement } from '../../launch/daemon-replacement-preflight'
import { PROTOCOL_VERSION } from '../../protocol/daemon-protocol-version'
import { DaemonCrashLoopError, DaemonRespawnThrottle } from '../../launch/daemon-respawn-throttle'
import { DaemonSpawner, type DaemonProcessHandle } from '../../launch/daemon-spawner'
import { replaceStaleOrMismatchedDaemon } from '../../launch/daemon-stale-replacement'
import type { DaemonEndpointIdentity } from '../../protocol/daemon-hello-protocol'
import {
  createCurrentDaemonAdapter,
  createCurrentDaemonRespawnHandler,
  noteDaemonIncarnationRetiredByRestart,
  reconcilePendingDeathsOnRestartCommit
} from './daemon-current-adapter'
import { LocalPtyProviderChangedError, runCoalescedDaemonRestart } from './daemon-restart-state'

const id = (pid: number, startedAtMs: number, launchNonce: string): DaemonEndpointIdentity => ({
  pid,
  startedAtMs,
  launchNonce
})

describe('daemon death tracker recovery edge cases', () => {
  const dirs: string[] = []

  afterEach(() => {
    trackMock.mockReset()
    clearDaemonExitRecords()
    clearHostQuitPending()
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('flushes only settled deaths across overlapping quit/uninstall fences, non-abort quit failures, and manual restart commit', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-death-veto-'))
    dirs.push(dir)
    const idA = id(8001, 1_000, 'veto-A')
    const idB = id(8002, 2_000, 'veto-B')
    let nowMs = 1_000
    let cur = idA
    let failSpawn = false
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const spawner = new DaemonSpawner({
        runtimeDir: dir,
        respawnThrottle: new DaemonRespawnThrottle({
          maxAttempts: 2,
          windowMs: 60_000,
          now: () => nowMs
        }),
        launcher: async () => {
          if (failSpawn) {
            throw new Error('spawn failed during pending quit')
          }
          return { launchNonce: cur.launchNonce, observedIdentity: cur, shutdown: async () => {} }
        }
      })
      await spawner.ensureRunning()
      const respawn = createCurrentDaemonRespawnHandler(spawner, () => idA)

      // Overlapping quit + uninstall validation fences: A settles (eligible), then B hits throttle (NOT eligible).
      markHostQuitPending()
      const releaseUninstall = acquireHostUninstallValidationFence()
      cur = idB
      await respawn('daemon_died') // attempt 2 -> B launched; A is settled & eligible
      await expect(respawn('daemon_died')).rejects.toBeInstanceOf(DaemonCrashLoopError) // B throttled!
      expect(trackMock).not.toHaveBeenCalled()

      // Releasing uninstall alone must NOT flush while quit is still pending.
      releaseUninstall()
      await Promise.resolve()
      expect(trackMock).not.toHaveBeenCalled()

      // Vetoing quit flushes ONLY settled A (1 event), leaving throttled B queued!
      clearHostQuitPending()
      await Promise.resolve()
      await Promise.resolve()
      expect(trackMock).toHaveBeenCalledTimes(1)

      // Manual restart commit flushes remaining throttled B immediately.
      nowMs += 60_000
      cur = id(8003, 3_000, 'veto-C')
      await spawner.ensureRunning()
      reconcilePendingDeathsOnRestartCommit(spawner)
      expect(trackMock).toHaveBeenCalledTimes(2)

      // Non-abort failure during pending quit flushes once quit is vetoed.
      trackMock.mockClear()
      nowMs += 60_000
      failSpawn = true
      markHostQuitPending()
      await expect(respawn('daemon_died')).rejects.toThrow('spawn failed during pending quit')
      expect(trackMock).not.toHaveBeenCalled()
      clearHostQuitPending()
      await Promise.resolve()
      await Promise.resolve()
      expect(trackMock).toHaveBeenCalledTimes(1)
    } finally {
      warnSpy.mockRestore()
    }
  })

  it('reconciles preflight stops vs attributed self-retirement, preserves unstopped B, and clears stale lastObservedLive on newer stop', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-death-preflight-'))
    dirs.push(dir)
    const idA = id(8101, 1_000, 'pre-A')
    const idB = id(8102, 2_000, 'pre-B')
    const idC = id(8103, 3_000, 'pre-C')
    let mode: 'A' | 'self-retire-fail' | 'B' | 'fail-before-stop' | 'C' | 'fail' = 'A'
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const spawner = new DaemonSpawner({
        runtimeDir: dir,
        respawnThrottle: new DaemonRespawnThrottle({ maxAttempts: 20, windowMs: 60_000 }),
        launcher: async (_s, _t, _p, _n, _sig, _owner, _cancel, _reason, onIncumbentReplaced) => {
          if (mode === 'self-retire-fail') {
            // Attributed self-retirement (PID file already unlinked): passes null.
            onIncumbentReplaced?.(null)
            throw new Error('child spawn failed after self-retire')
          }
          if (mode === 'fail-before-stop') {
            throw new Error('preflight failed before stopping B')
          }
          if (mode === 'fail') {
            throw new Error('still down')
          }
          const cur = mode === 'A' ? idA : mode === 'B' ? idB : idC
          return { launchNonce: cur.launchNonce, observedIdentity: cur, shutdown: async () => {} }
        }
      })
      await spawner.ensureRunning()
      const respawn = createCurrentDaemonRespawnHandler(spawner, () => idA)

      // Attributed self-retirement + spawn failure emits replaced once and must NOT emit died_respawn on retry.
      mode = 'self-retire-fail'
      await expect(respawn('stale_bundle')).rejects.toThrow('child spawn failed')
      mode = 'B'
      await respawn('daemon_died')
      expect(trackMock.mock.calls).toEqual([
        [
          'daemon_lifecycle',
          expect.objectContaining({ transition: 'replaced', reason: 'stale_bundle' })
        ]
      ])

      // Failure BEFORE stopping B retains B in lastObservedLive (auth still pinned to retired A);
      // a subsequent attributed self-retirement (onIncumbentReplaced(null)) + spawn failure must retire B too!
      trackMock.mockClear()
      mode = 'fail-before-stop'
      await expect(respawn('stale_bundle')).rejects.toThrow('preflight failed')
      expect(spawner.getHandle()).toBeNull()
      mode = 'self-retire-fail'
      await expect(respawn('stale_bundle')).rejects.toThrow('child spawn failed')
      mode = 'C'
      await respawn('daemon_died')
      expect(trackMock.mock.calls).toEqual([
        [
          'daemon_lifecycle',
          expect.objectContaining({ transition: 'replaced', reason: 'stale_bundle' })
        ]
      ])

      // Conversely, failure BEFORE stopping C with NO self-retirement retains C so its real death emits once.
      trackMock.mockClear()
      mode = 'fail-before-stop'
      await expect(respawn('stale_bundle')).rejects.toThrow('preflight failed')
      mode = 'B'
      await respawn('daemon_died')
      expect(trackMock).toHaveBeenCalledTimes(1)

      // If newer authenticated D is deliberately stopped while stale B sits in lastObservedLive,
      // failed retry must NOT emit a phantom death for stale B.
      trackMock.mockClear()
      const idD = id(8104, 4_000, 'pre-D')
      noteDaemonIncarnationRetiredByRestart(spawner, idD)
      spawner.resetHandle()
      const respawnD = createCurrentDaemonRespawnHandler(spawner, () => idD)
      mode = 'fail'
      await expect(respawnD('daemon_died')).rejects.toThrow('still down')
      expect(trackMock).not.toHaveBeenCalled()
    } finally {
      warnSpy.mockRestore()
    }
  })

  it('blocks queued recovery after shutdown, coalesces duplicate death reports, revives direct reconnects, and rejects reused PID exits', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-death-revive-'))
    dirs.push(dir)
    const pidPath = join(dir, 'daemon.pid')
    const idA = id(8201, 1_000, 'rev-A')
    const idB = id(8202, 2_000, 'rev-B')
    const idC = id(8203, 3_000, 'rev-C')
    const leaseB = vi.fn()
    const gate = Promise.withResolvers<void>()
    let launchCalls = 0
    let step: 'A' | 'fail' | 'B-gated' | 'C' | 'preserve-A' = 'A'
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const spawner = new DaemonSpawner({
        runtimeDir: dir,
        respawnThrottle: new DaemonRespawnThrottle({ maxAttempts: 20, windowMs: 60_000 }),
        launcher: async (): Promise<DaemonProcessHandle> => {
          launchCalls++
          if (step === 'fail') {
            throw new Error('transient hello timeout')
          }
          if (step === 'preserve-A') {
            return createPreservedDaemonHandle(dir, pidPath, idA)
          }
          if (step === 'B-gated') {
            await gate.promise
            return {
              launchNonce: idB.launchNonce,
              observedIdentity: idB,
              releaseAdoptionLease: leaseB,
              shutdown: async () => {}
            }
          }
          const cur = step === 'C' ? idC : idA
          return { launchNonce: cur.launchNonce, observedIdentity: cur, shutdown: async () => {} }
        }
      })
      const info = await spawner.ensureRunning()
      // Real createCurrentDaemonAdapter wires client.connectedListeners -> revival on any direct connect!
      const adapter = createCurrentDaemonAdapter(spawner, info, dir, join(dir, 'history'))
      const respawn = createCurrentDaemonRespawnHandler(spawner, () => idA)

      // Failed recovery retires A; direct client connect (connectedListeners, bypassing recordAuthenticatedIdentity) revives A!
      step = 'fail'
      await expect(respawn('daemon_died')).rejects.toThrow('transient hello timeout')
      expect(trackMock).toHaveBeenCalledTimes(1)
      vi.spyOn(adapter['client'], 'getDaemonIdentity').mockReturnValue(idA)
      adapter['client'].connectedListeners.eachIsolated((listener) => listener())
      adapter.dispose()
      const childA = new EventEmitter()
      watchLaunchedDaemonExit(childA, idA)
      childA.emit('exit', 11, null)
      warnSpy.mockClear()

      // Gate Call 2 on ACTUAL spawner handle publication of B (BEFORE Call 1 increments completedRecoverySeq):
      // Call 2 sees spawner.getHandle() === B yet MUST still coalesce without resetting B!
      const launchesBefore = launchCalls
      step = 'B-gated'
      let second!: Promise<(() => void) | undefined>
      const origEnsure = spawner.ensureRunning.bind(spawner)
      const ensureSpy = vi.spyOn(spawner, 'ensureRunning').mockImplementation((...args) => {
        const p = origEnsure(...args)
        void p.then(() => {
          expect(spawner.getHandle()?.observedIdentity).toEqual(idB)
          second = respawn('daemon_died')
        })
        return p
      })
      const first = respawn('daemon_died')
      gate.resolve()
      expect(await first).toBe(leaseB)
      ensureSpy.mockRestore()
      expect(await second).toBeUndefined()
      expect(launchCalls - launchesBefore).toBe(1)
      expect(spawner.getHandle()?.observedIdentity).toEqual(idB)
      expect(trackMock).toHaveBeenCalledTimes(2)
      expect(warnSpy).toHaveBeenCalledWith(
        '[daemon] Daemon process died (pid 8201, code 11) — respawning'
      )

      // Restart commits fresh successor C: already-dead B emits once, while a late timeout observing healthy C
      // before restart commit must NOT emit or retire healthy C (so C's later real death still emits!).
      trackMock.mockClear()
      const childB = new EventEmitter()
      watchLaunchedDaemonExit(childB, idB)
      childB.emit('exit', 13, null)
      warnSpy.mockClear()
      await runCoalescedDaemonRestart({}, async () => {
        await expect(respawn('daemon_died')).rejects.toBeInstanceOf(LocalPtyProviderChangedError)
        // Install healthy successor C before commit, then simulate a late old-adapter timeout seeing C.
        spawner.resetHandle()
        step = 'C'
        await spawner.ensureRunning()
        await expect(respawn('daemon_died')).rejects.toBeInstanceOf(LocalPtyProviderChangedError)
        reconcilePendingDeathsOnRestartCommit(spawner)
        return { status: 'restarted', killedCount: 0 }
      })
      expect(trackMock).toHaveBeenCalledTimes(1)
      expect(warnSpy).toHaveBeenCalledWith(
        '[daemon] Daemon process died (pid 8202, code 13) — respawning'
      )
      // Healthy C was NOT retired by the late timeout — its subsequent real exit emits and consumes C's exit record.
      trackMock.mockClear()
      const childC = new EventEmitter()
      watchLaunchedDaemonExit(childC, idC)
      childC.emit('exit', 14, null)
      warnSpy.mockClear()
      step = 'fail'
      await expect(respawn('daemon_died')).rejects.toThrow('transient hello timeout')
      expect(trackMock).toHaveBeenCalledTimes(1)
      expect(warnSpy).toHaveBeenCalledWith(
        '[daemon] Daemon process died (pid 8203, code 14) — respawning'
      )

      // Stale cached handle A + raw client-connect newer B (lastObservedLive):
      // 1) Intentional pre-stop failure preserves B (never overwrites with A);
      // 2) Intentional attributed self-retirement OR proven stop of B + failed spawn retires BOTH B and superseded A;
      // 3) Health-check proven kill of pending B + failed spawn retires superseded A too (0 died_respawn).
      const runRawProbeScenario = async (
        scenario:
          | 'pre-stop-fail'
          | 'self-retire-fail'
          | 'proven-idle-stop-fail'
          | 'health-kill-fail'
      ) => {
        trackMock.mockClear()
        const idOld = id(8301, 1_000, `raw-old-${scenario}`)
        const idNew = id(8302, 2_000, `raw-new-${scenario}`)
        let phase: 'init' | 'action' | 'retry' = 'init'
        const rawSpawner = new DaemonSpawner({
          runtimeDir: dir,
          respawnThrottle: new DaemonRespawnThrottle({ maxAttempts: 10, windowMs: 60_000 }),
          launcher: async (_s, _t, _p, _n, _sig, _owner, _cancel, _reason, onIncumbentReplaced) => {
            if (phase === 'init') {
              return {
                launchNonce: idOld.launchNonce,
                observedIdentity: idOld,
                shutdown: async () => {}
              }
            }
            if (phase === 'action') {
              if (scenario === 'self-retire-fail') {
                onIncumbentReplaced?.(null)
              } else if (scenario === 'proven-idle-stop-fail' || scenario === 'health-kill-fail') {
                onIncumbentReplaced?.(idNew)
              }
              throw new Error('raw launch failed')
            }
            throw new Error('raw retry failed')
          }
        })
        const rawInfo = await rawSpawner.ensureRunning()
        const rawAdapter = createCurrentDaemonAdapter(
          rawSpawner,
          rawInfo,
          dir,
          join(dir, 'history')
        )
        vi.spyOn(rawAdapter['client'], 'getDaemonIdentity').mockReturnValue(idNew)
        rawAdapter['client'].connectedListeners.eachIsolated((listener) => listener())
        rawAdapter.dispose()
        const childOld = new EventEmitter()
        watchLaunchedDaemonExit(childOld, idOld)
        childOld.emit('exit', 91, null)
        const childNew = new EventEmitter()
        watchLaunchedDaemonExit(childNew, idNew)
        childNew.emit('exit', scenario === 'self-retire-fail' ? 0 : 15, null)
        warnSpy.mockClear()
        phase = 'action'
        const rawRespawn = createCurrentDaemonRespawnHandler(rawSpawner, () => idOld)
        const triggerReason = scenario === 'health-kill-fail' ? 'daemon_died' : 'stale_bundle'
        await expect(rawRespawn(triggerReason)).rejects.toThrow('raw launch failed')
        phase = 'retry'
        await expect(rawRespawn('daemon_died')).rejects.toThrow('raw retry failed')
        await expect(rawRespawn('daemon_died')).rejects.toThrow('raw retry failed')
      }

      await runRawProbeScenario('pre-stop-fail')
      expect(trackMock).toHaveBeenCalledTimes(1)
      expect(warnSpy).toHaveBeenCalledWith(
        '[daemon] Daemon process died (pid 8302, code 15) — respawning'
      )
      await runRawProbeScenario('self-retire-fail')
      expect(trackMock.mock.calls).toEqual([
        [
          'daemon_lifecycle',
          expect.objectContaining({ transition: 'replaced', reason: 'stale_bundle' })
        ]
      ])
      await runRawProbeScenario('proven-idle-stop-fail')
      expect(trackMock).not.toHaveBeenCalled()
      await runRawProbeScenario('health-kill-fail')
      expect(trackMock).not.toHaveBeenCalled()

      // Queued recovery and in-flight shutdown rejection must BOTH emit 0 died_respawn with no host fence active.
      trackMock.mockClear()
      const enteredLaunch = Promise.withResolvers<void>()
      const shutGate = Promise.withResolvers<void>()
      let shutLaunches = 0
      const shutSpawner = new DaemonSpawner({
        runtimeDir: dir,
        respawnThrottle: new DaemonRespawnThrottle({ maxAttempts: 10, windowMs: 60_000 }),
        launcher: async () => {
          shutLaunches++
          enteredLaunch.resolve()
          await shutGate.promise
          return createPreservedDaemonHandle(dir, pidPath, idA)
        }
      })
      const shutRespawn = createCurrentDaemonRespawnHandler(shutSpawner, () => idA)
      const inFlight = shutRespawn('daemon_died')
      await enteredLaunch.promise
      const queued = shutRespawn('daemon_died')
      const queuedResult = queued.then(
        () => 'resolved',
        (err: unknown) => (err instanceof Error ? err.message : String(err))
      )
      const shutdownPromise = shutSpawner.shutdown()
      shutGate.resolve()
      await expect(inFlight).rejects.toThrow('shut down during startup')
      await shutdownPromise
      expect(await queuedResult).toContain('canceled during shutdown')
      expect(shutLaunches).toBe(1)
      expect(shutSpawner.getHandle()).toBeNull()
      expect(trackMock).not.toHaveBeenCalled()

      // Exit listener isolates throwing console.warn and rejects reused PIDs from an older incarnation.
      warnSpy.mockImplementation(() => {
        throw new Error('broken stderr')
      })
      const oldChild = new EventEmitter()
      watchLaunchedDaemonExit(oldChild, { pid: 4242, launchNonce: 'old-A', startedAtMs: 1_000 })
      expect(() => oldChild.emit('exit', 9, null)).not.toThrow()
      expect(
        takeLastDaemonExit(undefined, { pid: 4242, launchNonce: 'new-B', startedAtMs: 20_000 })
      ).toBeNull()
      expect(
        takeLastDaemonExit(undefined, { pid: 4242, launchNonce: 'old-A', startedAtMs: 1_000 })?.code
      ).toBe(9)
    } finally {
      warnSpy.mockRestore()
    }
  })

  it('preserves newer raw hello arriving mid-preflight, retires on replaced/retiring-timeout/handover-retiring, and distinguishes accepted vs refused disconnectOnly shutdownIfIdle', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-death-ack-'))
    dirs.push(dir)
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      // 1) Newer raw hello B arrives DURING intentional preflight that fails before stop -> B is NOT overwritten with A.
      const idA = id(8401, 1_000, 'mid-A')
      const idB = id(8402, 2_000, 'mid-B')
      let phase: 'init' | 'mid-fail' | 'retry' = 'init'
      let midAdapter!: ReturnType<typeof createCurrentDaemonAdapter>
      const spawner = new DaemonSpawner({
        runtimeDir: dir,
        respawnThrottle: new DaemonRespawnThrottle({ maxAttempts: 10, windowMs: 60_000 }),
        launcher: async () => {
          if (phase === 'init') {
            return { launchNonce: idA.launchNonce, observedIdentity: idA, shutdown: async () => {} }
          }
          if (phase === 'mid-fail') {
            vi.spyOn(midAdapter['client'], 'getDaemonIdentity').mockReturnValue(idB)
            midAdapter['client'].connectedListeners.eachIsolated((listener) => listener())
            throw new Error('preflight failed mid-way')
          }
          throw new Error('retry failed')
        }
      })
      const info = await spawner.ensureRunning()
      midAdapter = createCurrentDaemonAdapter(spawner, info, dir, join(dir, 'history'))
      const childB = new EventEmitter()
      watchLaunchedDaemonExit(childB, idB)
      const respawn = createCurrentDaemonRespawnHandler(spawner, () => idA)
      phase = 'mid-fail'
      await expect(respawn('stale_bundle')).rejects.toThrow('preflight failed mid-way')
      midAdapter.dispose()
      childB.emit('exit', 22, null)
      warnSpy.mockClear()
      phase = 'retry'
      await expect(respawn('daemon_died')).rejects.toThrow('retry failed')
      expect(trackMock).toHaveBeenCalledTimes(1)
      expect(warnSpy).toHaveBeenCalledWith(
        '[daemon] Daemon process died (pid 8402, code 22) — respawning'
      )

      const owner = id(8501, 1_000, 'stale-owner')
      // Real cleanupDaemonForProtocol on an already-dead endpoint must NEVER invoke onShutdownAccepted!
      let deadShutdownAccepted = false
      await cleanupDaemonForProtocol(dir, PROTOCOL_VERSION, owner, {
        idleOnly: true,
        observedPid: 999_999,
        onShutdownAccepted: () => {
          deadShutdownAccepted = true
        }
      })
      expect(deadShutdownAccepted).toBe(false)

      // 2) replaceStaleOrMismatchedDaemon only retires/tracks replaced when onShutdownAccepted fires;
      // unacknowledged crashes (cleaned/replaced without ack, or incumbent-exited) must NOT emit replaced or suppress died_respawn.
      const replacedCalls: unknown[] = []
      trackMock.mockClear()
      await replaceStaleOrMismatchedDaemon(
        {
          runtimeDir: dir,
          stalePackagedBundle: true,
          expectedOwner: owner,
          releaseAdoptionClient: () => {},
          preserveDaemon: async () => ({ adopted: true, shutdown: async () => {} }),
          onIncumbentReplaced: (inc) => {
            replacedCalls.push(['unack-replaced', inc])
          }
        },
        {
          cleanupIdleDaemon: async () => ({
            cleaned: false,
            killedCount: 0,
            idleOutcome: 'replaced'
          })
        }
      )
      await replaceStaleOrMismatchedDaemon(
        {
          runtimeDir: dir,
          stalePackagedBundle: true,
          expectedOwner: owner,
          releaseAdoptionClient: () => {},
          preserveDaemon: async () => ({ adopted: true, shutdown: async () => {} }),
          onIncumbentReplaced: (inc) => {
            replacedCalls.push(['unack-cleaned', inc])
          }
        },
        { cleanupIdleDaemon: async () => ({ cleaned: true, killedCount: 0 }) }
      )
      await replaceStaleOrMismatchedDaemon(
        {
          runtimeDir: dir,
          stalePackagedBundle: true,
          expectedOwner: owner,
          releaseAdoptionClient: () => {},
          preserveDaemon: async () => ({ adopted: true, shutdown: async () => {} }),
          tryLiveHandover: async () => ({ status: 'incumbent-exited' }),
          onIncumbentReplaced: (inc) => {
            replacedCalls.push(['incumbent-exited', inc])
          }
        },
        { cleanupIdleDaemon: async () => ({ cleaned: false, killedCount: 0, idleOutcome: 'busy' }) }
      )
      expect(replacedCalls).toEqual([])
      expect(trackMock).not.toHaveBeenCalled()

      // Acknowledged shutdown outcomes (via onShutdownAccepted) emit replaced AND notify onIncumbentReplaced once each.
      trackMock.mockClear()
      await replaceStaleOrMismatchedDaemon(
        {
          runtimeDir: dir,
          stalePackagedBundle: true,
          expectedOwner: owner,
          releaseAdoptionClient: () => {},
          preserveDaemon: async () => ({ adopted: true, shutdown: async () => {} }),
          onIncumbentReplaced: (inc) => {
            replacedCalls.push(['ack-replaced', inc])
          }
        },
        {
          cleanupIdleDaemon: async (_dir, _ver, _exp, opts) => {
            opts?.onShutdownAccepted?.()
            return { cleaned: false, killedCount: 0, idleOutcome: 'replaced' }
          }
        }
      )
      expect(trackMock).toHaveBeenCalledTimes(1)
      expect(trackMock).toHaveBeenCalledWith(
        'daemon_lifecycle',
        expect.objectContaining({ transition: 'replaced', reason: 'stale_bundle' })
      )
      await expect(
        replaceStaleOrMismatchedDaemon(
          {
            runtimeDir: dir,
            stalePackagedBundle: true,
            expectedOwner: owner,
            releaseAdoptionClient: () => {},
            preserveDaemon: async () => ({ adopted: true, shutdown: async () => {} }),
            onIncumbentReplaced: (inc) => {
              replacedCalls.push(['ack-timeout', inc])
            }
          },
          {
            cleanupIdleDaemon: async (_dir, _ver, _exp, opts) => {
              opts?.onShutdownAccepted?.()
              return { cleaned: false, killedCount: 0, idleOutcome: 'retiring-timeout' }
            }
          }
        )
      ).rejects.toThrow('did not exit in time')
      // Handover success fires onIncumbentReplaced ONCE (not twice); handover failure after ack fires ONCE.
      await replaceStaleOrMismatchedDaemon(
        {
          runtimeDir: dir,
          stalePackagedBundle: true,
          expectedOwner: owner,
          releaseAdoptionClient: () => {},
          preserveDaemon: async () => ({ adopted: true, shutdown: async () => {} }),
          tryLiveHandover: async (opts) => {
            opts?.onIncumbentRetiring?.()
            return {
              status: 'handed-over',
              handle: { launchNonce: 'staged-ok', shutdown: async () => {} }
            }
          },
          onIncumbentReplaced: (inc) => {
            replacedCalls.push(['handover-ok', inc])
          }
        },
        { cleanupIdleDaemon: async () => ({ cleaned: false, killedCount: 0, idleOutcome: 'busy' }) }
      )
      expect(replacedCalls).toEqual([
        ['ack-replaced', owner],
        ['ack-timeout', owner],
        ['handover-ok', owner]
      ])

      // 3) disconnectOnly shutdownIfIdle captures identity BEFORE dispatch: even if transport clears
      // client.getDaemonIdentity() before reply resolves and lastAuthenticatedIdentity is null,
      // accepted { retiring: true } retires B (0 died_respawn) while refused { retiring: false } keeps B reportable (1).
      const runDisconnectOnly = async (retiring: boolean) => {
        trackMock.mockClear()
        const idSucc = id(8601, 2_000, `succ-${retiring}`)
        let fail = false
        const s = new DaemonSpawner({
          runtimeDir: dir,
          respawnThrottle: new DaemonRespawnThrottle({ maxAttempts: 10, windowMs: 60_000 }),
          launcher: async () => {
            if (fail) {
              throw new Error('down')
            }
            return {
              launchNonce: idSucc.launchNonce,
              observedIdentity: idSucc,
              shutdown: async () => {}
            }
          }
        })
        const sInfo = await s.ensureRunning()
        const succAdapter = createCurrentDaemonAdapter(s, sInfo, dir, join(dir, 'history'))
        let liveIdentity: DaemonEndpointIdentity | null = idSucc
        vi.spyOn(succAdapter['client'], 'isConnected').mockReturnValue(true)
        vi.spyOn(succAdapter['client'], 'getDaemonIdentity').mockImplementation(() => liveIdentity)
        vi.spyOn(succAdapter['client'], 'request').mockImplementation(async () => {
          // Simulate daemon closing transport immediately on shutdownIfIdle, clearing client identity!
          liveIdentity = null
          return { retiring }
        })
        vi.spyOn(succAdapter['client'], 'disconnect').mockImplementation(() => {})
        await succAdapter.disconnectOnly()
        fail = true
        const retry = createCurrentDaemonRespawnHandler(s, () => idSucc)
        await expect(retry('daemon_died')).rejects.toThrow('down')
        return trackMock.mock.calls.length
      }
      expect(await runDisconnectOnly(true)).toBe(0)
      expect(await runDisconnectOnly(false)).toBe(1)

      // 4) Real runDaemonReplacementPreflight on an absent endpoint:
      // - confirmed code-139 abnormal exit vetoes inferred self-retirement (0 replaced, 1 died_respawn consuming code 139);
      // - clean code-0 exit allows inferred self-retirement (1 replaced, 0 died_respawn);
      // - failed launch after code-139 crash flushes immediately on non-throttle or queues for restart commit on throttle;
      // - concurrent idle retirement before settlement prevents false died_respawn when adopting C.
      const runAbsentPreflight = async (
        exitCode: number,
        failAfterPreflight: 'none' | 'error' | 'throttle'
      ) => {
        trackMock.mockClear()
        const subDir = mkdtempSync(
          join(tmpdir(), `orca-preflight-${exitCode}-${failAfterPreflight}-`)
        )
        dirs.push(subDir)
        let nowMs = 1_000
        const idPrev = id(8700 + exitCode, 1_000, `pf-prev-${exitCode}-${failAfterPreflight}`)
        const idNext = id(8750 + exitCode, 2_000, `pf-next-${exitCode}-${failAfterPreflight}`)
        let calls = 0
        const pfSpawner = new DaemonSpawner({
          runtimeDir: subDir,
          respawnThrottle: new DaemonRespawnThrottle({
            maxAttempts: failAfterPreflight === 'throttle' ? 1 : 10,
            windowMs: 60_000,
            now: () => nowMs
          }),
          launcher: async (
            socketPath,
            tokenPath,
            _pidPath,
            launchNonce,
            _sig,
            _owner,
            _cancel,
            replaceReason,
            onIncumbentReplaced
          ) => {
            calls++
            if (calls === 1) {
              return {
                launchNonce: idPrev.launchNonce,
                observedIdentity: idPrev,
                shutdown: async () => {}
              }
            }
            await prepareDaemonReplacement({
              runtimeDir: subDir,
              socketPath,
              tokenPath,
              entryPath: join(subDir, 'entry.js'),
              recoveryDeadlineMs: 1_000_000_000_000,
              attributedReason: replaceReason ?? null,
              initialOwner: null,
              adoptionIdentity: null,
              releaseAdoptionClient: () => {},
              takeAdoptionClient: () => null,
              preserveDaemon: async () => ({ adopted: true, shutdown: async () => {} }),
              launchNonce: launchNonce ?? 'next-nonce',
              onIncumbentReplaced
            })
            if (failAfterPreflight === 'error') {
              throw new Error('spawn failed after preflight')
            }
            return {
              launchNonce: idNext.launchNonce,
              observedIdentity: idNext,
              shutdown: async () => {}
            }
          }
        })
        await pfSpawner.ensureRunning()
        const child = new EventEmitter()
        watchLaunchedDaemonExit(child, idPrev)
        child.emit('exit', exitCode, null)
        warnSpy.mockClear()
        const pfRespawn = createCurrentDaemonRespawnHandler(pfSpawner, () => idPrev)
        if (failAfterPreflight === 'error') {
          await expect(pfRespawn('stale_bundle')).rejects.toThrow('spawn failed after preflight')
        } else if (failAfterPreflight === 'throttle') {
          await expect(pfRespawn('stale_bundle')).rejects.toBeInstanceOf(DaemonCrashLoopError)
          expect(trackMock).not.toHaveBeenCalled()
          nowMs += 60_000
          pfSpawner.resetHandle()
          await pfSpawner.ensureRunning()
          reconcilePendingDeathsOnRestartCommit(pfSpawner)
        } else {
          await pfRespawn('stale_bundle')
        }
      }

      await runAbsentPreflight(139, 'none')
      expect(trackMock.mock.calls).toEqual([
        [
          'daemon_lifecycle',
          { transition: 'retired', reason: 'died_respawn', live_session_count_bucket: 'unknown' }
        ]
      ])
      expect(warnSpy).toHaveBeenCalledWith(
        '[daemon] Daemon process died (pid 8839, code 139) — respawning'
      )

      await runAbsentPreflight(0, 'none')
      expect(trackMock.mock.calls).toEqual([
        [
          'daemon_lifecycle',
          expect.objectContaining({ transition: 'replaced', reason: 'stale_bundle' })
        ]
      ])

      await runAbsentPreflight(139, 'error')
      expect(trackMock.mock.calls).toEqual([
        [
          'daemon_lifecycle',
          { transition: 'retired', reason: 'died_respawn', live_session_count_bucket: 'unknown' }
        ]
      ])
      expect(warnSpy).toHaveBeenCalledWith(
        '[daemon] Daemon process died (pid 8839, code 139) — respawning'
      )

      await runAbsentPreflight(139, 'throttle')
      expect(trackMock.mock.calls).toEqual([
        [
          'daemon_lifecycle',
          { transition: 'retired', reason: 'died_respawn', live_session_count_bucket: 'unknown' }
        ]
      ])
      expect(warnSpy).toHaveBeenCalledWith(
        '[daemon] Daemon process died (pid 8839, code 139) — respawning'
      )

      // Concurrent idle retirement acknowledged during stale_bundle prevents false died_respawn when adopting C.
      trackMock.mockClear()
      const idConcA = id(8901, 1_000, 'conc-retire-A')
      const idConcC = id(8902, 2_000, 'conc-adopt-C')
      let concSeq = 0
      const concSpawner = new DaemonSpawner({
        runtimeDir: dir,
        launcher: async () => {
          concSeq++
          if (concSeq === 1) {
            return {
              launchNonce: idConcA.launchNonce,
              observedIdentity: idConcA,
              shutdown: async () => {}
            }
          }
          // Concurrent requestIdleRetirement/disconnectOnly acknowledged A before C settles.
          noteDaemonIncarnationRetiredByRestart(concSpawner, idConcA)
          return {
            launchNonce: idConcC.launchNonce,
            observedIdentity: idConcC,
            shutdown: async () => {}
          }
        }
      })
      await concSpawner.ensureRunning()
      const concRespawn = createCurrentDaemonRespawnHandler(concSpawner, () => idConcA)
      await concRespawn('stale_bundle')
      expect(trackMock).not.toHaveBeenCalled()

      // 5) requestIdleRetirement must require a LIVE client identity after ensureConnected and reopen
      // admission if the transport disconnected before dispatch (never trusting cached lastAuthenticatedIdentity).
      const idCached = id(8801, 1_000, 'cached-pre-disconnect')
      const idleSpawner = new DaemonSpawner({
        runtimeDir: dir,
        launcher: async () => ({
          launchNonce: idCached.launchNonce,
          observedIdentity: idCached,
          shutdown: async () => {}
        })
      })
      const idleInfo = await idleSpawner.ensureRunning()
      const idleAdapter = createCurrentDaemonAdapter(
        idleSpawner,
        idleInfo,
        dir,
        join(dir, 'history')
      )
      let liveId: DaemonEndpointIdentity | null = idCached
      vi.spyOn(idleAdapter['client'], 'getDaemonIdentity').mockImplementation(() => liveId)
      vi.spyOn(idleAdapter['client'], 'ensureConnected').mockImplementation(async () => {
        // Populate cached lastAuthenticatedIdentity on initial connect, then drop before idle dispatch.
        if (liveId) {
          idleAdapter['lastAuthenticatedIdentity'] = { ...liveId }
          liveId = null
        }
      })
      const requestSpy = vi.spyOn(idleAdapter['client'], 'request')
      const idleRes = await idleAdapter.requestIdleRetirement(idCached.launchNonce)
      expect(idleRes.state).toBe('unverifiable')
      expect(requestSpy).not.toHaveBeenCalled()
      expect(idleAdapter.isIdleRetirementAdmissionClosed()).toBe(false)
      idleAdapter.dispose()
    } finally {
      warnSpy.mockRestore()
    }
  })
})
