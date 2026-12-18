import { spawn } from 'node:child_process'
import { EventEmitter, once } from 'node:events'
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
import { DaemonEndpointOwnershipError } from '../../launch/daemon-endpoint-adoption'
import {
  clearDaemonExitRecords,
  takeLastDaemonExit,
  watchLaunchedDaemonExit
} from '../../launch/daemon-exit-record'
import { cleanupFailedChildLease } from '../../launch/daemon-launched-child'
import { createPreservedDaemonHandle } from '../../launch/daemon-preserved-handle'
import { DaemonCrashLoopError, DaemonRespawnThrottle } from '../../launch/daemon-respawn-throttle'
import { DaemonSpawner } from '../../launch/daemon-spawner'
import type { DaemonEndpointIdentity } from '../../protocol/daemon-hello-protocol'
import {
  createCurrentDaemonAdapter,
  createCurrentDaemonRespawnHandler,
  noteDaemonIncarnationObservedLive
} from './daemon-current-adapter'

const id = (pid: number, startedAtMs: number, launchNonce: string): DaemonEndpointIdentity => ({
  pid,
  startedAtMs,
  launchNonce
})

const DIED_EVENT = [
  'daemon_lifecycle',
  { transition: 'retired', reason: 'died_respawn', live_session_count_bucket: 'unknown' }
]

describe('daemon recovery reconciliation for late exits, superseded keys, and failed-lease child cleanup', () => {
  const dirs: string[] = []

  afterEach(() => {
    trackMock.mockReset()
    clearDaemonExitRecords()
    clearHostQuitPending()
    vi.restoreAllMocks()
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('retains unproven A as uncertain on failed preflight when newer B authenticates, and retires A superseded keys (clean X)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'topo-reconcile-abx-'))
    dirs.push(dir)
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    // 1) Newer B authenticates during failed stale_bundle preflight without stop ack on A;
    // code 139 for A arrives just AFTER rejection -> retry adopting B MUST emit A's died_respawn & consume 139!
    const idA = id(9011, 1_000, 'late-unc-A')
    const idB = id(9012, 2_000, 'late-unc-B')
    const childA = new EventEmitter()
    let step1 = 0
    let s1!: DaemonSpawner
    s1 = new DaemonSpawner({
      runtimeDir: dir,
      launcher: async () => {
        step1++
        if (step1 === 1) {
          watchLaunchedDaemonExit(childA, idA)
          return { launchNonce: idA.launchNonce, observedIdentity: idA, shutdown: async () => {} }
        }
        if (step1 === 2) {
          noteDaemonIncarnationObservedLive(s1, idB)
          throw new Error('preflight failed before stop')
        }
        return createPreservedDaemonHandle(dir, join(dir, 'daemon.pid'), idB)
      }
    })
    await s1.ensureRunning()
    const r1 = createCurrentDaemonRespawnHandler(s1, () => idA)
    await expect(r1('stale_bundle')).rejects.toThrow('preflight failed before stop')
    childA.emit('exit', 139, null)
    warnSpy.mockClear()
    await r1('daemon_died')
    expect(trackMock.mock.calls).toEqual([DIED_EVENT])
    expect(warnSpy).toHaveBeenCalledWith(
      '[daemon] Daemon process died (pid 9011, code 139) — respawning'
    )
    expect(takeLastDaemonExit(undefined, idA)).toBeNull()

    // 2) Cached clean X + real adapter hello authenticates unknown A (superseding X, NO exit on A!) ->
    // B authenticates & crashes 139 before lease failure -> emits ONLY B's died_respawn; next retry MUST NOT report X!
    trackMock.mockClear()
    const idX = id(9021, 1_000, 'sup-clean-X')
    const idMidA = id(9022, 2_000, 'sup-unknown-A')
    const idCrashB = id(9023, 3_000, 'sup-crash-B')
    const idNextC = id(9024, 4_000, 'sup-next-C')
    const childX = new EventEmitter()
    const childCrashB = new EventEmitter()
    let step2 = 0
    let s2!: DaemonSpawner
    let s2Adapter!: ReturnType<typeof createCurrentDaemonAdapter>
    s2 = new DaemonSpawner({
      runtimeDir: dir,
      launcher: async () => {
        step2++
        if (step2 === 1) {
          watchLaunchedDaemonExit(childX, idX)
          return { launchNonce: idX.launchNonce, observedIdentity: idX, shutdown: async () => {} }
        }
        if (step2 === 2) {
          watchLaunchedDaemonExit(childCrashB, idCrashB)
          vi.spyOn(s2Adapter['client'], 'getDaemonIdentity').mockReturnValue(idCrashB)
          s2Adapter['client'].connectedListeners.eachIsolated((listener) => listener())
          childCrashB.emit('exit', 139, null)
          throw new Error('lease failed after B crash')
        }
        return {
          launchNonce: idNextC.launchNonce,
          observedIdentity: idNextC,
          shutdown: async () => {}
        }
      }
    })
    const s2Info = await s2.ensureRunning()
    s2Adapter = createCurrentDaemonAdapter(s2, s2Info, dir, join(dir, 'history'))
    childX.emit('exit', 0, null)
    vi.spyOn(s2Adapter['client'], 'getDaemonIdentity').mockReturnValue(idMidA)
    s2Adapter['client'].connectedListeners.eachIsolated((listener) => listener())
    warnSpy.mockClear()
    const r2 = createCurrentDaemonRespawnHandler(s2, () => idX)
    await expect(r2('stale_bundle')).rejects.toThrow('lease failed after B crash')
    s2Adapter.dispose()
    expect(trackMock.mock.calls).toEqual([DIED_EVENT])
    expect(warnSpy).toHaveBeenCalledWith(
      '[daemon] Daemon process died (pid 9023, code 139) — respawning'
    )
    trackMock.mockClear()
    await r2('daemon_died')
    expect(trackMock).not.toHaveBeenCalled()
  })

  it('retains unconfirmed intermediate B rescued by C for late code-139 reconciliation on quit veto and retry', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'topo-reconcile-inter-'))
    dirs.push(dir)
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    for (const trigger of ['stale_bundle', 'daemon_died'] as const) {
      trackMock.mockClear()
      const idA = id(9031, 1_000, `inter-A-${trigger}`)
      const idB = id(9032, 2_000, `inter-B-${trigger}`)
      const idC = id(9033, 3_000, `inter-C-${trigger}`)
      const childB = new EventEmitter()
      let step = 0
      let s!: DaemonSpawner
      s = new DaemonSpawner({
        runtimeDir: dir,
        launcher: async (_s, _t, _p, _n, _sig, _owner, _cancel, _reason, onIncumbentReplaced) => {
          step++
          if (step === 1) {
            return { launchNonce: idA.launchNonce, observedIdentity: idA, shutdown: async () => {} }
          }
          if (trigger === 'stale_bundle') {
            onIncumbentReplaced?.(idA)
          }
          watchLaunchedDaemonExit(childB, idB)
          noteDaemonIncarnationObservedLive(s, idB)
          // C rescues the endpoint BEFORE B's exit callback fires!
          noteDaemonIncarnationObservedLive(s, idC)
          return createPreservedDaemonHandle(dir, join(dir, 'daemon.pid'), idC)
        }
      })
      await s.ensureRunning()
      const r = createCurrentDaemonRespawnHandler(s, () => idA)
      markHostQuitPending()
      await r(trigger)
      expect(trackMock).not.toHaveBeenCalled()
      // Late code 139 arrives AFTER rescue success, BEFORE quit veto!
      childB.emit('exit', 139, null)
      warnSpy.mockClear()
      clearHostQuitPending()
      await Promise.resolve()
      await Promise.resolve()
      expect(trackMock.mock.calls).toEqual(
        trigger === 'stale_bundle' ? [DIED_EVENT] : [DIED_EVENT, DIED_EVENT]
      )
      expect(warnSpy).toHaveBeenCalledWith(
        '[daemon] Daemon process died (pid 9032, code 139) — respawning'
      )
      expect(takeLastDaemonExit(undefined, idB)).toBeNull()
    }
  })

  it('distinguishes host-delivered SIGTERM/SIGKILL in cleanupFailedChildLease from genuine pre-signal crashes and ESRCH', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'topo-reconcile-lease-kill-'))
    dirs.push(dir)
    const pidPath = join(dir, 'daemon.pid')
    vi.spyOn(console, 'warn').mockImplementation(() => {})

    // 1) Host delivers SIGTERM to live B on lease ownership mismatch -> returns true and consumes host-killed exit.
    const liveChild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 60_000)'], {
      stdio: 'ignore',
      windowsHide: true
    })
    const idHostKilled = id(liveChild.pid!, 1_000, 'host-killed-B')
    watchLaunchedDaemonExit(liveChild, idHostKilled)
    try {
      const stoppedByHost = await cleanupFailedChildLease(
        { child: liveChild, identity: idHostKilled },
        pidPath,
        new DaemonEndpointOwnershipError('owner mismatch')
      )
      expect(stoppedByHost).toBe(true)
      expect(takeLastDaemonExit(undefined, idHostKilled)).toBeNull()
    } finally {
      if (liveChild.exitCode === null && liveChild.signalCode === null) {
        liveChild.kill('SIGKILL')
      }
    }

    // 2) Pre-signal crash (code 139 before cleanupFailedChildLease runs) -> returns false and preserves code-139 exit!
    const crashedChild = spawn(process.execPath, ['-e', 'process.exit(139)'], {
      stdio: 'ignore',
      windowsHide: true
    })
    const idCrashed = id(crashedChild.pid!, 2_000, 'pre-signal-crash-B')
    watchLaunchedDaemonExit(crashedChild, idCrashed)
    await once(crashedChild, 'exit')
    const stoppedCrashed = await cleanupFailedChildLease(
      { child: crashedChild, identity: idCrashed },
      pidPath,
      new DaemonEndpointOwnershipError('owner mismatch')
    )
    expect(stoppedCrashed).toBe(false)
    expect(takeLastDaemonExit(undefined, idCrashed)?.code).toBe(139)

    // 3) Zombie race: child already died (code 139, signal null) in OS zombie state so process.kill(SIGTERM)
    // returns true without ESRCH, then Node emits exit [139, null] -> MUST return false and preserve code 139!
    const zombieChild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 60_000)'], {
      stdio: 'ignore',
      windowsHide: true
    })
    const idZombie = id(zombieChild.pid!, 3_000, 'zombie-crash-B')
    watchLaunchedDaemonExit(zombieChild, idZombie)
    const killSpy = vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
      if (pid === zombieChild.pid && signal === 'SIGTERM') {
        // Deliver asynchronously AFTER process.kill returns so sentSignals already contains SIGTERM.
        queueMicrotask(() => zombieChild.emit('exit', 139, null))
        return true
      }
      return true
    })
    try {
      const stoppedZombie = await cleanupFailedChildLease(
        { child: zombieChild, identity: idZombie },
        pidPath,
        new DaemonEndpointOwnershipError('owner mismatch')
      )
      expect(stoppedZombie).toBe(false)
      expect(takeLastDaemonExit(undefined, idZombie)?.code).toBe(139)
    } finally {
      killSpy.mockRestore()
      if (zombieChild.exitCode === null && zombieChild.signalCode === null) {
        zombieChild.kill('SIGKILL')
      }
    }
  })

  it('enforces single disposition per incarnation, preserves code-0 classification/logs, retains superseded activeBefore and dual-failed intermediates, and preserves eligibility across throttles/vetoes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'topo-reconcile-r21-'))
    dirs.push(dir)
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    // 1) Authenticated A on unacknowledged fresh launch + late code 139 -> 1 died_respawn (never 2);
    // authenticated A on inferred self-retirement during pending quit + late code 139 -> 1 died_respawn (0 stale_bundle).
    for (const inferred of [false, true]) {
      trackMock.mockClear()
      const idA = id(9101, 1_000, `single-disp-A-${inferred}`)
      const idB = id(9102, 2_000, `single-disp-B-${inferred}`)
      const idC = id(9103, 3_000, `single-disp-C-${inferred}`)
      const childA = new EventEmitter()
      let step = 0
      let s!: DaemonSpawner
      s = new DaemonSpawner({
        runtimeDir: dir,
        launcher: async (_s, _t, _p, _n, _sig, _owner, _cancel, _reason, onIncumbentReplaced) => {
          step++
          if (step === 1) {
            watchLaunchedDaemonExit(childA, idA)
            return { launchNonce: idA.launchNonce, observedIdentity: idA, shutdown: async () => {} }
          }
          if (step === 2) {
            noteDaemonIncarnationObservedLive(s, idA)
            if (inferred) {
              onIncumbentReplaced?.(null)
            }
            return { launchNonce: idB.launchNonce, observedIdentity: idB, shutdown: async () => {} }
          }
          return createPreservedDaemonHandle(dir, join(dir, 'daemon.pid'), idC)
        }
      })
      await s.ensureRunning()
      const r = createCurrentDaemonRespawnHandler(s, () => idA)
      if (inferred) {
        markHostQuitPending()
        await r('stale_bundle')
        childA.emit('exit', 139, null)
        clearHostQuitPending()
        await Promise.resolve()
        await Promise.resolve()
        expect(trackMock.mock.calls).toEqual([DIED_EVENT])
      } else {
        await r('stale_bundle')
        expect(trackMock.mock.calls).toEqual([DIED_EVENT])
        childA.emit('exit', 139, null)
        await r('stale_bundle')
        expect(trackMock.mock.calls).toEqual([DIED_EVENT])
      }
    }

    // 2) Code 0 is NOT consumed before classification on intentional fresh/failed launch with mid-call A reconnect,
    // AND daemon_died still logs `(pid ..., code 0)`.
    trackMock.mockClear()
    const idCleanA = id(9111, 1_000, 'clean-log-A')
    const idCleanB = id(9112, 2_000, 'clean-log-B')
    const childCleanA = new EventEmitter()
    let cStep = 0
    let sClean!: DaemonSpawner
    sClean = new DaemonSpawner({
      runtimeDir: dir,
      launcher: async () => {
        cStep++
        if (cStep === 1) {
          watchLaunchedDaemonExit(childCleanA, idCleanA)
          return {
            launchNonce: idCleanA.launchNonce,
            observedIdentity: idCleanA,
            shutdown: async () => {}
          }
        }
        noteDaemonIncarnationObservedLive(sClean, idCleanA)
        childCleanA.emit('exit', 0, null)
        return {
          launchNonce: idCleanB.launchNonce,
          observedIdentity: idCleanB,
          shutdown: async () => {}
        }
      }
    })
    await sClean.ensureRunning()
    const rClean = createCurrentDaemonRespawnHandler(sClean, () => idCleanA)
    await rClean('stale_bundle')
    expect(trackMock).not.toHaveBeenCalled()

    trackMock.mockClear()
    const idAuto0 = id(9115, 1_000, 'auto-code0-A')
    const idAutoNext = id(9116, 2_000, 'auto-code0-B')
    const childAuto0 = new EventEmitter()
    let a0Step = 0
    const sAuto0 = new DaemonSpawner({
      runtimeDir: dir,
      launcher: async () => {
        a0Step++
        if (a0Step === 1) {
          watchLaunchedDaemonExit(childAuto0, idAuto0)
          return {
            launchNonce: idAuto0.launchNonce,
            observedIdentity: idAuto0,
            shutdown: async () => {}
          }
        }
        return {
          launchNonce: idAutoNext.launchNonce,
          observedIdentity: idAutoNext,
          shutdown: async () => {}
        }
      }
    })
    await sAuto0.ensureRunning()
    childAuto0.emit('exit', 0, null)
    warnSpy.mockClear()
    const rAuto0 = createCurrentDaemonRespawnHandler(sAuto0, () => idAuto0)
    await rAuto0('daemon_died')
    expect(trackMock.mock.calls).toEqual([DIED_EVENT])
    expect(warnSpy).toHaveBeenCalledWith(
      '[daemon] Daemon process died (pid 9115, code 0) — respawning'
    )

    // 3) Concurrent authenticated B replaces lastObservedLive before adoption succeeds ->
    // A's late code 139 before quit veto MUST still emit & consume 139!
    trackMock.mockClear()
    const idAdoptA = id(9121, 1_000, 'adopt-sup-A')
    const idAdoptB = id(9122, 2_000, 'adopt-sup-B')
    const childAdoptA = new EventEmitter()
    let adStep = 0
    let sAdopt!: DaemonSpawner
    sAdopt = new DaemonSpawner({
      runtimeDir: dir,
      launcher: async () => {
        adStep++
        if (adStep === 1) {
          watchLaunchedDaemonExit(childAdoptA, idAdoptA)
          return {
            launchNonce: idAdoptA.launchNonce,
            observedIdentity: idAdoptA,
            shutdown: async () => {}
          }
        }
        noteDaemonIncarnationObservedLive(sAdopt, idAdoptB)
        return createPreservedDaemonHandle(dir, join(dir, 'daemon.pid'), idAdoptB)
      }
    })
    await sAdopt.ensureRunning()
    const rAdopt = createCurrentDaemonRespawnHandler(sAdopt, () => idAdoptA)
    markHostQuitPending()
    await rAdopt('stale_bundle')
    childAdoptA.emit('exit', 139, null)
    warnSpy.mockClear()
    clearHostQuitPending()
    await Promise.resolve()
    await Promise.resolve()
    expect(trackMock.mock.calls).toEqual([DIED_EVENT])
    expect(warnSpy).toHaveBeenCalledWith(
      '[daemon] Daemon process died (pid 9121, code 139) — respawning'
    )

    // 4) Dual failed leases (B and C both authenticate, both fail -> survivor === null):
    // B's late code 139 before quit veto MUST flush on BOTH stale_bundle and daemon_died!
    for (const trigger of ['stale_bundle', 'daemon_died'] as const) {
      trackMock.mockClear()
      const idDualA = id(9131, 1_000, `dual-A-${trigger}`)
      const idDualB = id(9132, 2_000, `dual-B-${trigger}`)
      const idDualC = id(9133, 3_000, `dual-C-${trigger}`)
      const childDualB = new EventEmitter()
      let dStep = 0
      let sDual!: DaemonSpawner
      sDual = new DaemonSpawner({
        runtimeDir: dir,
        launcher: async (_s, _t, _p, _n, _sig, _owner, _cancel, _reason, onIncumbentReplaced) => {
          dStep++
          if (dStep === 1) {
            return {
              launchNonce: idDualA.launchNonce,
              observedIdentity: idDualA,
              shutdown: async () => {}
            }
          }
          if (trigger === 'stale_bundle') {
            onIncumbentReplaced?.(idDualA)
          }
          watchLaunchedDaemonExit(childDualB, idDualB)
          noteDaemonIncarnationObservedLive(sDual, idDualB)
          noteDaemonIncarnationObservedLive(sDual, idDualC)
          throw new Error('both leases failed')
        }
      })
      await sDual.ensureRunning()
      const rDual = createCurrentDaemonRespawnHandler(sDual, () => idDualA)
      markHostQuitPending()
      await expect(rDual(trigger)).rejects.toThrow('both leases failed')
      childDualB.emit('exit', 139, null)
      warnSpy.mockClear()
      clearHostQuitPending()
      await Promise.resolve()
      await Promise.resolve()
      expect(trackMock.mock.calls).toEqual(
        trigger === 'stale_bundle' ? [DIED_EVENT] : [DIED_EVENT, DIED_EVENT]
      )
      expect(warnSpy).toHaveBeenCalledWith(
        '[daemon] Daemon process died (pid 9132, code 139) — respawning'
      )
    }

    // 5) Previously settled intermediate B retains eligibleForFlush: true when its 139 arrives just BEFORE
    // C's throttled retry during pending quit -> quit veto flushes B ONLY while throttled C stays ineligible!
    trackMock.mockClear()
    const idThrotA = id(9141, 1_000, 'throt-inter-A')
    const idThrotB = id(9142, 2_000, 'throt-inter-B')
    const idThrotC = id(9143, 3_000, 'throt-inter-C')
    const childThrotB = new EventEmitter()
    let tStep = 0
    let sThrot!: DaemonSpawner
    sThrot = new DaemonSpawner({
      runtimeDir: dir,
      respawnThrottle: new DaemonRespawnThrottle({ maxAttempts: 2, windowMs: 60_000 }),
      launcher: async (_s, _t, _p, _n, _sig, _owner, _cancel, _reason, onIncumbentReplaced) => {
        tStep++
        if (tStep === 1) {
          return {
            launchNonce: idThrotA.launchNonce,
            observedIdentity: idThrotA,
            shutdown: async () => {}
          }
        }
        onIncumbentReplaced?.(idThrotA)
        watchLaunchedDaemonExit(childThrotB, idThrotB)
        noteDaemonIncarnationObservedLive(sThrot, idThrotB)
        noteDaemonIncarnationObservedLive(sThrot, idThrotC)
        return createPreservedDaemonHandle(dir, join(dir, 'daemon.pid'), idThrotC)
      }
    })
    await sThrot.ensureRunning()
    const rThrot = createCurrentDaemonRespawnHandler(sThrot, () => idThrotA)
    markHostQuitPending()
    await rThrot('stale_bundle') // attempt 2: C rescues B; B retained as settled uncertain (eligibleForFlush: true)
    childThrotB.emit('exit', 139, null) // arrives just BEFORE C's throttled retry!
    await expect(rThrot('daemon_died')).rejects.toBeInstanceOf(DaemonCrashLoopError)
    expect(trackMock).not.toHaveBeenCalled()
    warnSpy.mockClear()
    clearHostQuitPending()
    await Promise.resolve()
    await Promise.resolve()
    expect(trackMock.mock.calls).toEqual([DIED_EVENT])
    expect(warnSpy).toHaveBeenCalledWith(
      '[daemon] Daemon process died (pid 9142, code 139) — respawning'
    )

    // 6) Final authenticated B of a failed lease when C authenticates just AFTER rejection (overwriting
    // lastObservedLive with C): B's late code 139 MUST still flush on quit veto on BOTH stale_bundle & daemon_died!
    for (const trigger of ['stale_bundle', 'daemon_died'] as const) {
      trackMock.mockClear()
      const idPostA = id(9151, 1_000, `post-auth-A-${trigger}`)
      const idPostB = id(9152, 2_000, `post-auth-B-${trigger}`)
      const idPostC = id(9153, 3_000, `post-auth-C-${trigger}`)
      const childPostB = new EventEmitter()
      let pStep = 0
      let sPost!: DaemonSpawner
      sPost = new DaemonSpawner({
        runtimeDir: dir,
        launcher: async (_s, _t, _p, _n, _sig, _owner, _cancel, _reason, onIncumbentReplaced) => {
          pStep++
          if (pStep === 1) {
            return {
              launchNonce: idPostA.launchNonce,
              observedIdentity: idPostA,
              shutdown: async () => {}
            }
          }
          if (trigger === 'stale_bundle') {
            onIncumbentReplaced?.(idPostA)
          }
          watchLaunchedDaemonExit(childPostB, idPostB)
          noteDaemonIncarnationObservedLive(sPost, idPostB)
          throw new Error('lease B failed before C connected')
        }
      })
      await sPost.ensureRunning()
      const rPost = createCurrentDaemonRespawnHandler(sPost, () => idPostA)
      markHostQuitPending()
      await expect(rPost(trigger)).rejects.toThrow('lease B failed before C connected')
      // C authenticates AFTER rejection (overwriting lastObservedLive with C), then B exits 139!
      noteDaemonIncarnationObservedLive(sPost, idPostC)
      childPostB.emit('exit', 139, null)
      warnSpy.mockClear()
      clearHostQuitPending()
      await Promise.resolve()
      await Promise.resolve()
      expect(trackMock.mock.calls).toEqual(
        trigger === 'stale_bundle' ? [DIED_EVENT] : [DIED_EVENT, DIED_EVENT]
      )
      expect(warnSpy).toHaveBeenCalledWith(
        '[daemon] Daemon process died (pid 9152, code 139) — respawning'
      )
      expect(takeLastDaemonExit(undefined, idPostB)).toBeNull()
    }

    // 7) Uncertain A from an uninstall-canceled inferred replacement upgrades to eligibleForFlush: true
    // once validation releases and a successful retry installs B during pending quit -> A's late 139 flushes on veto!
    trackMock.mockClear()
    const idUpA = id(9161, 1_000, 'upgrade-unc-A')
    const idUpB = id(9162, 2_000, 'upgrade-unc-B')
    const childUpA = new EventEmitter()
    let upStep = 0
    let releaseUpFence!: () => void
    const sUp = new DaemonSpawner({
      runtimeDir: dir,
      launcher: async (_s, _t, _p, _n, _sig, _owner, _cancel, _reason, onIncumbentReplaced) => {
        upStep++
        if (upStep === 1) {
          watchLaunchedDaemonExit(childUpA, idUpA)
          return {
            launchNonce: idUpA.launchNonce,
            observedIdentity: idUpA,
            shutdown: async () => {}
          }
        }
        if (upStep === 2) {
          onIncumbentReplaced?.(null)
          releaseUpFence = acquireHostUninstallValidationFence()
          throw new Error('Daemon startup canceled during uninstall')
        }
        return {
          launchNonce: idUpB.launchNonce,
          observedIdentity: idUpB,
          shutdown: async () => {}
        }
      }
    })
    await sUp.ensureRunning()
    const rUp = createCurrentDaemonRespawnHandler(sUp, () => idUpA)
    await expect(rUp('stale_bundle')).rejects.toThrow('canceled during uninstall')
    releaseUpFence()
    await Promise.resolve()
    await Promise.resolve()
    expect(trackMock).not.toHaveBeenCalled()
    // Successful retry during pending quit upgrades uncertain A -> eligibleForFlush: true!
    markHostQuitPending()
    await rUp('daemon_died')
    expect(trackMock).not.toHaveBeenCalled()
    childUpA.emit('exit', 139, null)
    warnSpy.mockClear()
    clearHostQuitPending()
    await Promise.resolve()
    await Promise.resolve()
    expect(trackMock.mock.calls).toEqual([DIED_EVENT])
    expect(warnSpy).toHaveBeenCalledWith(
      '[daemon] Daemon process died (pid 9161, code 139) — respawning'
    )
    expect(takeLastDaemonExit(undefined, idUpA)).toBeNull()

    // 8) Quit veto firing mid-recovery MUST serialize behind active recovery so B's exit record is NOT
    // consumed before preflight/stale-kill inspects it (no double-counting stale_bundle + died_respawn).
    trackMock.mockClear()
    const idSerA = id(9171, 1_000, 'ser-veto-A')
    const idSerB = id(9172, 2_000, 'ser-veto-B')
    const idSerC = id(9173, 3_000, 'ser-veto-C')
    const childSerB = new EventEmitter()
    const inPreflight = Promise.withResolvers<void>()
    const releasePreflight = Promise.withResolvers<void>()
    let serStep = 0
    let sSer!: DaemonSpawner
    sSer = new DaemonSpawner({
      runtimeDir: dir,
      launcher: async (_s, _t, _p, _n, _sig, _owner, _cancel, _reason, onIncumbentReplaced) => {
        serStep++
        if (serStep === 1) {
          return {
            launchNonce: idSerA.launchNonce,
            observedIdentity: idSerA,
            shutdown: async () => {}
          }
        }
        if (serStep === 2) {
          onIncumbentReplaced?.(idSerA)
          watchLaunchedDaemonExit(childSerB, idSerB)
          noteDaemonIncarnationObservedLive(sSer, idSerB)
          throw new Error('lease B failed during pending quit')
        }
        // Step 3: active recovery is mid-preflight inspecting B's exit while quit is vetoed!
        inPreflight.resolve()
        await releasePreflight.promise
        // Veto flush MUST NOT have consumed B's exit record yet!
        expect(takeLastDaemonExit(undefined, idSerB)?.code).toBe(139)
        // Re-record exit as if peekDaemonExitRecord had seen code 139 without consuming it:
        const replayChild = new EventEmitter()
        watchLaunchedDaemonExit(replayChild, idSerB)
        replayChild.emit('exit', 139, null)
        onIncumbentReplaced?.(null)
        return {
          launchNonce: idSerC.launchNonce,
          observedIdentity: idSerC,
          shutdown: async () => {}
        }
      }
    })
    await sSer.ensureRunning()
    const rSer = createCurrentDaemonRespawnHandler(sSer, () => idSerA)
    markHostQuitPending()
    await expect(rSer('stale_bundle')).rejects.toThrow('lease B failed during pending quit')
    childSerB.emit('exit', 139, null)
    const activeRecovery = rSer('stale_bundle')
    await inPreflight.promise
    clearHostQuitPending()
    await Promise.resolve()
    await Promise.resolve()
    // Veto flush stayed queued behind activeRecovery -> 0 events emitted mid-flight!
    expect(trackMock).not.toHaveBeenCalled()
    warnSpy.mockClear()
    releasePreflight.resolve()
    await activeRecovery
    await Promise.resolve()
    await Promise.resolve()
    expect(trackMock.mock.calls).toEqual([DIED_EVENT])
    expect(warnSpy).toHaveBeenCalledWith(
      '[daemon] Daemon process died (pid 9172, code 139) — respawning'
    )

    // 9) Clean code-0 exit on B after lease failure is NOT consumed before owning classification:
    // intentional fresh launch emits 0 died_respawn, and automatic daemon_died still logs `(pid ..., code 0)`.
    for (const mode of ['stale_bundle', 'daemon_died'] as const) {
      trackMock.mockClear()
      const idC0A = id(9181, 1_000, `c0-lease-A-${mode}`)
      const idC0B = id(9182, 2_000, `c0-lease-B-${mode}`)
      const idC0C = id(9183, 3_000, `c0-lease-C-${mode}`)
      const childC0B = new EventEmitter()
      let c0Step = 0
      let sC0!: DaemonSpawner
      sC0 = new DaemonSpawner({
        runtimeDir: dir,
        launcher: async (_s, _t, _p, _n, _sig, _owner, _cancel, _reason, onIncumbentReplaced) => {
          c0Step++
          if (c0Step === 1) {
            return {
              launchNonce: idC0A.launchNonce,
              observedIdentity: idC0A,
              shutdown: async () => {}
            }
          }
          if (c0Step === 2) {
            onIncumbentReplaced?.(idC0A)
            watchLaunchedDaemonExit(childC0B, idC0B)
            noteDaemonIncarnationObservedLive(sC0, idC0B)
            throw new Error('lease B failed')
          }
          return {
            launchNonce: idC0C.launchNonce,
            observedIdentity: idC0C,
            shutdown: async () => {}
          }
        }
      })
      await sC0.ensureRunning()
      const rC0 = createCurrentDaemonRespawnHandler(sC0, () => idC0A)
      await expect(rC0('stale_bundle')).rejects.toThrow('lease B failed')
      childC0B.emit('exit', 0, null)
      warnSpy.mockClear()
      await rC0(mode)
      if (mode === 'stale_bundle') {
        expect(trackMock).not.toHaveBeenCalled()
      } else {
        expect(trackMock.mock.calls).toEqual([DIED_EVENT])
        expect(warnSpy).toHaveBeenCalledWith(
          '[daemon] Daemon process died (pid 9182, code 0) — respawning'
        )
      }
    }

    // 10) Unchanged-connection ensureConnected() (no new hello on connectedListeners) MUST NOT drop
    // B from uncertainPredecessors -> when C later connects and B exits 139, quit veto still flushes B!
    trackMock.mockClear()
    const idUnchA = id(9191, 1_000, 'unchanged-A')
    const idUnchB = id(9192, 2_000, 'unchanged-B')
    const idUnchC = id(9193, 3_000, 'unchanged-C')
    const childUnchB = new EventEmitter()
    let uStep = 0
    let sUnch!: DaemonSpawner
    let uAdapter!: ReturnType<typeof createCurrentDaemonAdapter>
    sUnch = new DaemonSpawner({
      runtimeDir: dir,
      launcher: async (_s, _t, _p, _n, _sig, _owner, _cancel, _reason, onIncumbentReplaced) => {
        uStep++
        if (uStep === 1) {
          return {
            launchNonce: idUnchA.launchNonce,
            observedIdentity: idUnchA,
            shutdown: async () => {}
          }
        }
        onIncumbentReplaced?.(idUnchA)
        watchLaunchedDaemonExit(childUnchB, idUnchB)
        vi.spyOn(uAdapter['client'], 'getDaemonIdentity').mockReturnValue(idUnchB)
        uAdapter['client'].connectedListeners.eachIsolated((listener) => listener())
        throw new Error('lease B failed')
      }
    })
    const uInfo = await sUnch.ensureRunning()
    uAdapter = createCurrentDaemonAdapter(sUnch, uInfo, dir, join(dir, 'history'))
    vi.spyOn(uAdapter['client'], 'ensureConnected').mockResolvedValue(undefined)
    vi.spyOn(uAdapter['client'], 'notify').mockImplementation(() => true)
    const rUnch = createCurrentDaemonRespawnHandler(sUnch, () => idUnchA)
    markHostQuitPending()
    await expect(rUnch('stale_bundle')).rejects.toThrow('lease B failed')
    // Stale unchanged-connection ensureConnected() (no connectedListeners hello!) must NOT clear uncertain B.
    await uAdapter['ensureConnected']()
    // C connects later via real connectedListeners hello, then B exits 139 -> quit veto MUST flush B!
    vi.spyOn(uAdapter['client'], 'getDaemonIdentity').mockReturnValue(idUnchC)
    uAdapter['client'].connectedListeners.eachIsolated((listener) => listener())
    childUnchB.emit('exit', 139, null)
    warnSpy.mockClear()
    clearHostQuitPending()
    await Promise.resolve()
    await Promise.resolve()
    uAdapter.dispose()
    expect(trackMock.mock.calls).toEqual([DIED_EVENT])
    expect(warnSpy).toHaveBeenCalledWith(
      '[daemon] Daemon process died (pid 9192, code 139) — respawning'
    )
    expect(takeLastDaemonExit(undefined, idUnchB)).toBeNull()
  })
})
