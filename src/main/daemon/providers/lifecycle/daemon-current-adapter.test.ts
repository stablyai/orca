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
import { createPreservedDaemonHandle } from '../../launch/daemon-preserved-handle'
import { prepareDaemonReplacement } from '../../launch/daemon-replacement-preflight'
import { DaemonCrashLoopError, DaemonRespawnThrottle } from '../../launch/daemon-respawn-throttle'
import { DaemonSpawner, type DaemonProcessHandle } from '../../launch/daemon-spawner'
import type { DaemonEndpointIdentity } from '../../protocol/daemon-hello-protocol'
import type { DaemonReplaceReason } from '../../../../shared/telemetry/daemon-lifecycle-telemetry'
import {
  createCurrentDaemonAdapter,
  createCurrentDaemonRespawnHandler,
  noteDaemonIncarnationObservedLive,
  noteDaemonIncarnationRetiredByRestart,
  reconcilePendingDeathsOnRestartCommit
} from './daemon-current-adapter'
import { runCoalescedDaemonRestart } from './daemon-restart-state'

const DIED_EVENT = [
  'daemon_lifecycle',
  { transition: 'retired', reason: 'died_respawn', live_session_count_bucket: 'unknown' }
]

const id = (pid: number, startedAtMs: number, launchNonce: string): DaemonEndpointIdentity => ({
  pid,
  startedAtMs,
  launchNonce
})

describe('createCurrentDaemonRespawnHandler telemetry and attribution invariants', () => {
  const dirs: string[] = []

  afterEach(() => {
    trackMock.mockReset()
    clearDaemonExitRecords()
    clearHostQuitPending()
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('tracks ordered incarnations A->B before reconnect, stale handle vs newer auth, and PID-scoped exits', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-current-adapter-order-'))
    dirs.push(dir)
    let nowMs = 1_000
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const idA = id(1001, 1_000, 'inc-A')
      const idB = id(1002, 2_000, 'inc-B')
      let phase: 'A' | 'B' | 'fail' = 'A'
      const spawner = new DaemonSpawner({
        runtimeDir: dir,
        respawnThrottle: new DaemonRespawnThrottle({
          maxAttempts: 4,
          windowMs: 60_000,
          now: () => nowMs
        }),
        launcher: async (): Promise<DaemonProcessHandle> => {
          if (phase === 'fail') {
            throw new Error('spawn failed')
          }
          const cur = phase === 'A' ? idA : idB
          // Real child readiness registers watchLaunchedDaemonExit BEFORE ensureRunning settles.
          watchLaunchedDaemonExit(new EventEmitter(), cur.pid)
          return { launchNonce: cur.launchNonce, observedIdentity: cur, shutdown: async () => {} }
        }
      })

      await spawner.ensureRunning()
      // Adapter stays pinned on stale auth A while A dies and fresh B starts then dies before reconnect.
      const respawn = createCurrentDaemonRespawnHandler(spawner, () => idA)

      const childA = new EventEmitter()
      watchLaunchedDaemonExit(childA, idA.pid)
      childA.emit('exit', 1, null)
      warnSpy.mockClear()

      // A dies -> B starts (calling watchLaunchedDaemonExit(childB, 1002)) -> A's PID 1001 exit survives!
      phase = 'B'
      await respawn('daemon_died')
      expect(trackMock.mock.calls).toEqual([DIED_EVENT])
      expect(warnSpy).toHaveBeenCalledWith(
        '[daemon] Daemon process died (pid 1001, code 1) — respawning'
      )

      // B dies BEFORE adapter reconnects (auth is still stale A!), followed by failed retries + throttle.
      const childB = new EventEmitter()
      watchLaunchedDaemonExit(childB, idB.pid)
      childB.emit('exit', 2, null)
      warnSpy.mockClear()
      phase = 'fail'
      await expect(respawn('daemon_died')).rejects.toThrow('spawn failed')
      await expect(respawn('daemon_died')).rejects.toThrow('spawn failed')
      for (let i = 0; i < 3; i++) {
        nowMs += 6_000
        await expect(respawn('daemon_died')).rejects.toBeInstanceOf(DaemonCrashLoopError)
      }
      // Exactly 2 deaths total (A once, B once) — stale auth A must NOT emit a 3rd death.
      expect(trackMock).toHaveBeenCalledTimes(2)
      expect(warnSpy).toHaveBeenCalledWith(
        '[daemon] Daemon process died (pid 1002, code 2) — respawning'
      )

      // Separate spawner: stale handle A + newer auth B must count B's death once, never double-count A+B,
      // and explicit `null` expectedPid must never wildcard-consume a relay exit.
      trackMock.mockClear()
      const relayChild = new EventEmitter()
      watchLaunchedDaemonExit(relayChild, 9999)
      relayChild.emit('exit', 137, null)
      expect(takeLastDaemonExit(undefined, null)).toBeNull()

      const idStale = id(2001, 1_000, 'stale-A')
      const idNewer = id(2002, 2_000, 'newer-B')
      let allowStart = true
      const spawner2 = new DaemonSpawner({
        runtimeDir: dir,
        respawnThrottle: new DaemonRespawnThrottle({ maxAttempts: 5, windowMs: 60_000 }),
        launcher: async () => {
          if (!allowStart) {
            throw new Error('down')
          }
          return {
            launchNonce: idStale.launchNonce,
            observedIdentity: idStale,
            shutdown: async () => {}
          }
        }
      })
      await spawner2.ensureRunning()
      const respawn2 = createCurrentDaemonRespawnHandler(spawner2, () => idNewer)
      const newerChild = new EventEmitter()
      watchLaunchedDaemonExit(newerChild, idNewer.pid)
      newerChild.emit('exit', 7, null)
      warnSpy.mockClear()
      allowStart = false
      await expect(respawn2('daemon_died')).rejects.toThrow('down')
      await expect(respawn2('daemon_died')).rejects.toThrow('down')
      expect(trackMock).toHaveBeenCalledTimes(1)
      expect(warnSpy).toHaveBeenCalledWith(
        '[daemon] Daemon process died (pid 2002, code 7) — respawning'
      )
      expect(takeLastDaemonExit(undefined, 9999)?.pid).toBe(9999)
    } finally {
      warnSpy.mockRestore()
    }
  })

  it('uses real preserved handles for survivor re-adoption, respects uninstall/quit fences, survives adapter swap, and isolates throwing diagnostics', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-current-adapter-preserved-'))
    dirs.push(dir)
    const pidPath = join(dir, 'daemon.pid')
    let nowMs = 10_000
    const survivor = id(4100, 1_000, 'survivor-1')
    const replacement = id(4200, 2_000, 'replacement-2')
    let mode: 'preserve' | 'uninstall-error' | 'replace' = 'preserve'
    const leaseRelease = vi.fn()
    const observedReasons: (DaemonReplaceReason | undefined)[] = []

    const spawner = new DaemonSpawner({
      runtimeDir: dir,
      respawnThrottle: new DaemonRespawnThrottle({
        maxAttempts: 4,
        windowMs: 60_000,
        now: () => nowMs
      }),
      launcher: async (_s, _t, _p, _n, _sig, _owner, _cancel, replaceReason) => {
        observedReasons.push(replaceReason)
        if (mode === 'uninstall-error') {
          throw new Error('Daemon startup canceled during uninstall')
        }
        if (mode === 'preserve') {
          // Real preserved handle: sets `observedIdentity` without fabricating `launchNonce`.
          const h = createPreservedDaemonHandle(dir, pidPath, survivor)
          expect(h.launchNonce).toBeUndefined()
          return h
        }
        return {
          launchNonce: replacement.launchNonce,
          observedIdentity: replacement,
          releaseAdoptionLease: leaseRelease,
          shutdown: async () => {}
        }
      }
    })

    const info = await spawner.ensureRunning()
    const respawn1 = createCurrentDaemonRespawnHandler(spawner, () => survivor)

    // Two transient re-adoptions of the real preserved survivor emit 0 deaths.
    await respawn1('daemon_died')
    await respawn1('daemon_died')
    expect(trackMock).not.toHaveBeenCalled()

    // Survivor now actually dies while throttled -> pending death must survive adapter replacement!
    await respawn1('daemon_died') // consumes 4th attempt (still survivor)
    const survivorChild = new EventEmitter()
    watchLaunchedDaemonExit(survivorChild, survivor.pid)
    survivorChild.emit('exit', 1, null)
    await expect(respawn1('daemon_died')).rejects.toBeInstanceOf(DaemonCrashLoopError)
    expect(trackMock).not.toHaveBeenCalled()

    // New adapter handler on the SAME spawner retains the pending death.
    const respawn2 = createCurrentDaemonRespawnHandler(spawner, () => null)

    // Plain Error from acquireHostUninstallValidationFence() must NOT emit died_respawn.
    nowMs += 60_000
    mode = 'uninstall-error'
    const releaseFence = acquireHostUninstallValidationFence()
    try {
      await expect(respawn2('daemon_died')).rejects.toThrow('uninstall')
      expect(trackMock).not.toHaveBeenCalled()
    } finally {
      releaseFence()
    }

    // Success settling while host quit is pending must NOT emit died_respawn, yet MUST transfer lease.
    mode = 'replace'
    markHostQuitPending()
    const quitLease = await respawn2('daemon_died')
    clearHostQuitPending()
    expect(trackMock).not.toHaveBeenCalled()
    expect(quitLease).toBe(leaseRelease)

    // Pending death is NOT discarded by intentional replacement, and throwing console.warn
    // must NOT reject recovery or drop the adoption lease.
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {
      throw new Error('broken logger')
    })
    try {
      const nextLease = await respawn2('stale_bundle')
      expect(nextLease).toBe(leaseRelease)
      expect(trackMock.mock.calls).toEqual([DIED_EVENT])
      expect(observedReasons.at(-1)).toBe('stale_bundle')
    } finally {
      warnSpy.mockRestore()
    }

    // Verify real createCurrentDaemonAdapter wires cleanly and closed-adapter dispose fences probes.
    const adapter = createCurrentDaemonAdapter(spawner, info, dir, join(dir, 'history'))
    adapter.dispose()
  })

  it('preserves live handle on throttled replacement and coalesces synchronous ensureRunning reentry', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-spawner-reentry-'))
    dirs.push(dir)
    let launchCalls = 0
    let reentrantPromise: Promise<unknown> | null = null
    let spawner!: DaemonSpawner

    spawner = new DaemonSpawner({
      runtimeDir: dir,
      respawnThrottle: new DaemonRespawnThrottle({ maxAttempts: 1, windowMs: 60_000 }),
      launcher: () => {
        launchCalls++
        if (launchCalls === 1) {
          reentrantPromise = spawner.ensureRunning()
        }
        return Promise.resolve({
          launchNonce: 'once',
          observedIdentity: id(5001, 1_000, 'once'),
          shutdown: async () => {}
        })
      }
    })

    const first = await spawner.ensureRunning()
    const second = await reentrantPromise
    expect(launchCalls).toBe(1)
    expect(second).toEqual(first)

    const respawn = createCurrentDaemonRespawnHandler(spawner)
    await expect(respawn('stale_bundle')).rejects.toBeInstanceOf(DaemonCrashLoopError)
    expect(spawner.getHandle()?.launchNonce).toBe('once')
  })

  it('preserves pending A across vetoed quit when B survives, keeps pinned stale auth retired past 65 launches, and ignores older auth while newer B is pending', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-current-adapter-queue-'))
    dirs.push(dir)
    const pidPath = join(dir, 'daemon.pid')
    let nowMs = 1_000
    const idA = id(6001, 1_000, 'q-A')
    const idB = id(6002, 2_000, 'q-B')
    let nextHandle!: () => DaemonProcessHandle
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const spawner = new DaemonSpawner({
        runtimeDir: dir,
        respawnThrottle: new DaemonRespawnThrottle({
          maxAttempts: 200,
          windowMs: 60_000,
          now: () => nowMs
        }),
        launcher: async () => nextHandle()
      })
      nextHandle = () => ({
        launchNonce: idA.launchNonce,
        observedIdentity: idA,
        shutdown: async () => {}
      })
      await spawner.ensureRunning()
      const respawn = createCurrentDaemonRespawnHandler(spawner, () => idA)

      // A dies during pending quit -> B launches (A stays pending, 0 emitted).
      markHostQuitPending()
      nextHandle = () => ({
        launchNonce: idB.launchNonce,
        observedIdentity: idB,
        shutdown: async () => {}
      })
      await respawn('daemon_died')
      clearHostQuitPending()
      expect(trackMock).not.toHaveBeenCalled()

      // Quit vetoed: B hits transient disconnect and is re-adopted as survivor -> A MUST still emit!
      nextHandle = () => createPreservedDaemonHandle(dir, pidPath, idB)
      await respawn('daemon_died')
      expect(trackMock.mock.calls).toEqual([DIED_EVENT])

      // Pin stale auth A across 68 launches without reconnect -> A must stay retired (never emit a 69th!).
      trackMock.mockClear()
      for (let i = 1; i <= 68; i++) {
        const cur = id(7000 + i, 3_000 + i, `churn-${i}`)
        nextHandle = () => ({
          launchNonce: cur.launchNonce,
          observedIdentity: cur,
          shutdown: async () => {}
        })
        await respawn('daemon_died')
      }
      expect(trackMock).toHaveBeenCalledTimes(68)
      // Failed retry with handle=null and stale auth A must emit 0.
      trackMock.mockClear()
      nextHandle = () => {
        throw new Error('down')
      }
      await expect(respawn('daemon_died')).rejects.toThrow('down')
      expect(trackMock).toHaveBeenCalledTimes(1) // only churn-68
      await expect(respawn('daemon_died')).rejects.toThrow('down')
      expect(trackMock).toHaveBeenCalledTimes(1) // stale auth A still retired!
    } finally {
      warnSpy.mockRestore()
    }
  })

  it('rechecks abnormal exits after mid-recovery reconnects, cancels restart-blocked preflight without phantom death, and drops deferred replacements on late proven retirement', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-current-adapter-r17-'))
    dirs.push(dir)
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      // 1) Transient direct reconnect drops pending A mid-recovery, then A exits 139 and B launches ->
      // MUST still emit 1 died_respawn consuming code 139!
      const idA = id(7501, 1_000, 'reconn-A')
      const idB = id(7502, 2_000, 'reconn-B')
      const childA = new EventEmitter()
      let step = 0
      let spawner1!: DaemonSpawner
      spawner1 = new DaemonSpawner({
        runtimeDir: dir,
        launcher: async () => {
          step++
          if (step === 1) {
            watchLaunchedDaemonExit(childA, idA)
            return { launchNonce: idA.launchNonce, observedIdentity: idA, shutdown: async () => {} }
          }
          // Concurrent listProcesses reconnects to A mid-recovery, then A dies 139 and B launches.
          noteDaemonIncarnationObservedLive(spawner1, idA)
          childA.emit('exit', 139, null)
          return { launchNonce: idB.launchNonce, observedIdentity: idB, shutdown: async () => {} }
        }
      })
      await spawner1.ensureRunning()
      warnSpy.mockClear()
      const respawn1 = createCurrentDaemonRespawnHandler(spawner1, () => idA)
      await respawn1('daemon_died')
      expect(trackMock.mock.calls).toEqual([DIED_EVENT])
      expect(warnSpy).toHaveBeenCalledWith(
        '[daemon] Daemon process died (pid 7501, code 139) — respawning'
      )
      expect(takeLastDaemonExit(undefined, idA)).toBeNull()

      // 2) Manual restart starting mid-probe blocks preflight with typed cancellation so still-live A
      // does NOT emit died_respawn before restart confirms its deliberate stop.
      trackMock.mockClear()
      const restartDir = mkdtempSync(join(tmpdir(), 'orca-r17-restart-block-'))
      dirs.push(restartDir)
      const idLiveA = id(process.pid, 1_000, 'restart-live-A')
      const idNextB = id(7602, 2_000, 'restart-next-B')
      let rStep = 0
      const spawner2 = new DaemonSpawner({
        runtimeDir: restartDir,
        launcher: async (socketPath, tokenPath, _pidPath, launchNonce) => {
          rStep++
          if (rStep === 1) {
            return {
              launchNonce: idLiveA.launchNonce,
              observedIdentity: idLiveA,
              shutdown: async () => {}
            }
          }
          if (rStep === 2) {
            await prepareDaemonReplacement({
              runtimeDir: restartDir,
              socketPath,
              tokenPath,
              entryPath: join(restartDir, 'entry.js'),
              recoveryDeadlineMs: 1_000_000_000_000,
              attributedReason: null,
              initialOwner: idLiveA,
              adoptionIdentity: null,
              isRestartInFlight: () => true,
              releaseAdoptionClient: () => {},
              takeAdoptionClient: () => null,
              preserveDaemon: async () => {
                throw new Error('rescue failed')
              },
              launchNonce: launchNonce ?? 'next-nonce'
            })
          }
          return {
            launchNonce: idNextB.launchNonce,
            observedIdentity: idNextB,
            shutdown: async () => {}
          }
        }
      })
      await spawner2.ensureRunning()
      const respawn2 = createCurrentDaemonRespawnHandler(spawner2, () => idLiveA)
      await expect(respawn2('daemon_died')).rejects.toThrow('requires a new confirmation')
      // Still-live A MUST NOT emit died_respawn when manual restart blocked replacement!
      expect(trackMock).not.toHaveBeenCalled()
      // Manual restart confirms deliberate stop of A and commits B -> still 0 died_respawn!
      noteDaemonIncarnationRetiredByRestart(spawner2, idLiveA)
      await spawner2.ensureRunning()
      reconcilePendingDeathsOnRestartCommit(spawner2)
      expect(trackMock).not.toHaveBeenCalled()

      // 3) Late proven retirement after deferred inferred replacement settles during pending quit
      // drops A from pendingReplacements so quit veto emits neither stale_bundle nor died_respawn.
      trackMock.mockClear()
      const idLateA = id(7701, 1_000, 'late-retire-A')
      const idLateB = id(7702, 2_000, 'late-retire-B')
      const childLateA = new EventEmitter()
      let lateStep = 0
      const spawner3 = new DaemonSpawner({
        runtimeDir: dir,
        launcher: async (_s, _t, _p, _n, _sig, _owner, _cancel, _reason, onIncumbentReplaced) => {
          lateStep++
          if (lateStep === 1) {
            watchLaunchedDaemonExit(childLateA, idLateA)
            return {
              launchNonce: idLateA.launchNonce,
              observedIdentity: idLateA,
              shutdown: async () => {}
            }
          }
          onIncumbentReplaced?.(null)
          return {
            launchNonce: idLateB.launchNonce,
            observedIdentity: idLateB,
            shutdown: async () => {}
          }
        }
      })
      await spawner3.ensureRunning()
      const respawn3 = createCurrentDaemonRespawnHandler(spawner3, () => idLateA)
      markHostQuitPending()
      await respawn3('stale_bundle')
      noteDaemonIncarnationRetiredByRestart(spawner3, idLateA)
      childLateA.emit('exit', 139, null)
      clearHostQuitPending()
      await Promise.resolve()
      await Promise.resolve()
      expect(trackMock).not.toHaveBeenCalled()
    } finally {
      warnSpy.mockRestore()
    }
  })

  it('rechecks throttled pending B after null-activeBefore reconnect, flushes ordinary failures after early-returning restarts, and cancels early adoption reprobe blocked by restart', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-current-adapter-r18-'))
    dirs.push(dir)
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      // 1) A dies -> B launches (auth still retired A) -> B throttled (handle cleared, activeBefore === null) ->
      // throttle expires -> mid-recovery reconnect drops pending B, B exits 139, C launches -> MUST emit B's died_respawn!
      let nowMs = 10_000
      const idA = id(7801, 1_000, 'null-ab-A')
      const idB = id(7802, 2_000, 'null-ab-B')
      const idC = id(7803, 3_000, 'null-ab-C')
      const childB = new EventEmitter()
      let s1Step = 0
      let s1!: DaemonSpawner
      s1 = new DaemonSpawner({
        runtimeDir: dir,
        respawnThrottle: new DaemonRespawnThrottle({
          maxAttempts: 2,
          windowMs: 60_000,
          now: () => nowMs
        }),
        launcher: async () => {
          s1Step++
          if (s1Step === 1) {
            return { launchNonce: idA.launchNonce, observedIdentity: idA, shutdown: async () => {} }
          }
          if (s1Step === 2) {
            watchLaunchedDaemonExit(childB, idB)
            return { launchNonce: idB.launchNonce, observedIdentity: idB, shutdown: async () => {} }
          }
          // activeBefore is null here (handle cleared, auth pinned to retired A); transient reconnect drops pending B!
          noteDaemonIncarnationObservedLive(s1, idB)
          childB.emit('exit', 139, null)
          return { launchNonce: idC.launchNonce, observedIdentity: idC, shutdown: async () => {} }
        }
      })
      await s1.ensureRunning()
      const r1 = createCurrentDaemonRespawnHandler(s1, () => idA)
      await r1('daemon_died') // attempt 2: A dies, B launches
      expect(trackMock).toHaveBeenCalledTimes(1)
      await expect(r1('daemon_died')).rejects.toBeInstanceOf(DaemonCrashLoopError) // B queued, handle cleared
      expect(s1.getHandle()).toBeNull()
      trackMock.mockClear()
      nowMs += 60_001
      warnSpy.mockClear()
      await r1('daemon_died') // C launches -> B's 139 MUST still emit & consume!
      expect(trackMock.mock.calls).toEqual([DIED_EVENT])
      expect(warnSpy).toHaveBeenCalledWith(
        '[daemon] Daemon process died (pid 7802, code 139) — respawning'
      )
      expect(takeLastDaemonExit(undefined, idB)).toBeNull()

      // 2) Unrelated spawn EACCES during an early-returning restart (confirmation-required / relay-only)
      // MUST flush both confirmed code-139 death and clean inferred stale_bundle once the restart settles.
      for (const exitCode of [139, 0]) {
        trackMock.mockClear()
        const idEarlyA = id(7810 + exitCode, 1_000, `early-restart-${exitCode}`)
        const childEarly = new EventEmitter()
        const enteredLaunch = Promise.withResolvers<void>()
        const releaseLaunch = Promise.withResolvers<void>()
        let eStep = 0
        const sEarly = new DaemonSpawner({
          runtimeDir: dir,
          launcher: async (_s, _t, _p, _n, _sig, _owner, _cancel, _reason, onIncumbentReplaced) => {
            eStep++
            if (eStep === 1) {
              watchLaunchedDaemonExit(childEarly, idEarlyA)
              return {
                launchNonce: idEarlyA.launchNonce,
                observedIdentity: idEarlyA,
                shutdown: async () => {}
              }
            }
            if (exitCode === 0) {
              onIncumbentReplaced?.(null)
            }
            enteredLaunch.resolve()
            await releaseLaunch.promise
            throw new Error('unrelated spawn EACCES')
          }
        })
        await sEarly.ensureRunning()
        childEarly.emit('exit', exitCode, null)
        const rEarly = createCurrentDaemonRespawnHandler(sEarly, () => idEarlyA)
        const inflight = rEarly('stale_bundle')
        await enteredLaunch.promise
        const restartGate = Promise.withResolvers<void>()
        const restartPromise = runCoalescedDaemonRestart({ relayOnly: true }, async () => {
          await restartGate.promise
          return { status: 'confirmation-required', killedCount: 0, adopted: undefined }
        })
        releaseLaunch.resolve()
        await expect(inflight).rejects.toThrow('unrelated spawn EACCES')
        expect(trackMock).not.toHaveBeenCalled()
        restartGate.resolve()
        await restartPromise
        await Promise.resolve()
        await Promise.resolve()
        expect(trackMock.mock.calls).toEqual(
          exitCode === 139
            ? [DIED_EVENT]
            : [
                [
                  'daemon_lifecycle',
                  expect.objectContaining({ transition: 'replaced', reason: 'stale_bundle' })
                ]
              ]
        )
      }

      // 3) Early adoption path (!mayReplace() && adoptionIdentity -> reprobeOwner()) blocked by restart:
      // even if restart finishes BEFORE reprobeOwner fails, typed cancellation prevents phantom died_respawn.
      trackMock.mockClear()
      const adoptDir = mkdtempSync(join(tmpdir(), 'orca-r18-adopt-reprobe-'))
      dirs.push(adoptDir)
      const idAdoptA = id(7851, 1_000, 'adopt-reprobe-A')
      let restartActive = true
      let aStep = 0
      const sAdopt = new DaemonSpawner({
        runtimeDir: adoptDir,
        launcher: async (socketPath, tokenPath, _pidPath, launchNonce) => {
          aStep++
          if (aStep === 1) {
            return {
              launchNonce: idAdoptA.launchNonce,
              observedIdentity: idAdoptA,
              shutdown: async () => {}
            }
          }
          await prepareDaemonReplacement({
            runtimeDir: adoptDir,
            socketPath,
            tokenPath,
            entryPath: join(adoptDir, 'entry.js'),
            recoveryDeadlineMs: 1_000_000_000_000,
            attributedReason: null,
            initialOwner: idAdoptA,
            adoptionIdentity: idAdoptA,
            isRestartInFlight: () => restartActive,
            releaseAdoptionClient: () => {},
            takeAdoptionClient: () => null,
            preserveDaemon: async () => {
              // Restart finishes BEFORE reprobe/rescue fails!
              restartActive = false
              throw new Error('reprobe timed out')
            },
            launchNonce: launchNonce ?? 'adopt-next'
          })
          return {
            launchNonce: idAdoptA.launchNonce,
            observedIdentity: idAdoptA,
            shutdown: async () => {}
          }
        }
      })
      await sAdopt.ensureRunning()
      const rAdopt = createCurrentDaemonRespawnHandler(sAdopt, () => idAdoptA)
      await expect(rAdopt('daemon_died')).rejects.toThrow('restart blocked adoption')
      expect(trackMock).not.toHaveBeenCalled()

      // 4) Intentional stale_bundle replaces A -> launches B -> concurrent listProcesses authenticates B ->
      // B exits 139 before its adoption lease completes (throwing) -> catch MUST emit B's died_respawn & consume 139!
      trackMock.mockClear()
      const idSuccA = id(7901, 1_000, 'succ-fail-A')
      const idSuccB = id(7902, 2_000, 'succ-fail-B')
      const childSuccB = new EventEmitter()
      let succStep = 0
      let sSucc!: DaemonSpawner
      sSucc = new DaemonSpawner({
        runtimeDir: dir,
        launcher: async (_s, _t, _p, _n, _sig, _owner, _cancel, _reason, onIncumbentReplaced) => {
          succStep++
          if (succStep === 1) {
            return {
              launchNonce: idSuccA.launchNonce,
              observedIdentity: idSuccA,
              shutdown: async () => {}
            }
          }
          onIncumbentReplaced?.(idSuccA)
          watchLaunchedDaemonExit(childSuccB, idSuccB)
          noteDaemonIncarnationObservedLive(sSucc, idSuccB)
          childSuccB.emit('exit', 139, null)
          throw new Error('adoption lease failed after B crashed')
        }
      })
      await sSucc.ensureRunning()
      warnSpy.mockClear()
      const rSucc = createCurrentDaemonRespawnHandler(sSucc, () => idSuccA)
      await expect(rSucc('stale_bundle')).rejects.toThrow('adoption lease failed')
      expect(trackMock.mock.calls).toEqual([DIED_EVENT])
      expect(warnSpy).toHaveBeenCalledWith(
        '[daemon] Daemon process died (pid 7902, code 139) — respawning'
      )
      expect(takeLastDaemonExit(undefined, idSuccB)).toBeNull()

      // 5) Same on BOTH stale_bundle and daemon_died when rescue adoption then authenticates C (overwriting
      // lastObservedLive with C): B's earlier mid-recovery authentication + code 139 MUST STILL emit & consume!
      for (const trigger of ['stale_bundle', 'daemon_died'] as const) {
        trackMock.mockClear()
        const idRescA = id(7911, 1_000, `rescue-A-${trigger}`)
        const idRescB = id(7912, 2_000, `rescue-B-${trigger}`)
        const idRescC = id(7913, 3_000, `rescue-C-${trigger}`)
        const childRescB = new EventEmitter()
        let rescStep = 0
        let sResc!: DaemonSpawner
        sResc = new DaemonSpawner({
          runtimeDir: dir,
          launcher: async (_s, _t, _p, _n, _sig, _owner, _cancel, _reason, onIncumbentReplaced) => {
            rescStep++
            if (rescStep === 1) {
              return {
                launchNonce: idRescA.launchNonce,
                observedIdentity: idRescA,
                shutdown: async () => {}
              }
            }
            if (trigger === 'stale_bundle') {
              onIncumbentReplaced?.(idRescA)
            }
            watchLaunchedDaemonExit(childRescB, idRescB)
            noteDaemonIncarnationObservedLive(sResc, idRescB)
            childRescB.emit('exit', 139, null)
            // Rescue adoption authenticates C (overwriting lastObservedLive with C) and succeeds with C.
            noteDaemonIncarnationObservedLive(sResc, idRescC)
            return createPreservedDaemonHandle(dir, join(dir, 'daemon.pid'), idRescC)
          }
        })
        await sResc.ensureRunning()
        warnSpy.mockClear()
        const rResc = createCurrentDaemonRespawnHandler(sResc, () => idRescA)
        await rResc(trigger)
        expect(trackMock.mock.calls).toEqual(
          trigger === 'stale_bundle' ? [DIED_EVENT] : [DIED_EVENT, DIED_EVENT]
        )
        expect(warnSpy).toHaveBeenCalledWith(
          '[daemon] Daemon process died (pid 7912, code 139) — respawning'
        )
        expect(takeLastDaemonExit(undefined, idRescB)).toBeNull()
      }
    } finally {
      warnSpy.mockRestore()
    }
  })
})
