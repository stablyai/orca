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
import { DaemonSpawner } from '../../launch/daemon-spawner'
import type { DaemonEndpointIdentity } from '../../protocol/daemon-hello-protocol'
import {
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
    const dir = mkdtempSync(join(tmpdir(), 'orca-reconcile-abx-'))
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

    // 2) Cached clean X + raw probe authenticates A (superseding X) -> B authenticates & crashes 139 before lease failure ->
    // emits ONLY B's died_respawn; next automatic retry MUST NOT report clean X (code 0) as died_respawn!
    trackMock.mockClear()
    const idX = id(9021, 1_000, 'sup-clean-X')
    const idMidA = id(9022, 2_000, 'sup-clean-A')
    const idCrashB = id(9023, 3_000, 'sup-crash-B')
    const idNextC = id(9024, 4_000, 'sup-next-C')
    const childX = new EventEmitter()
    const childMidA = new EventEmitter()
    const childCrashB = new EventEmitter()
    let step2 = 0
    let s2!: DaemonSpawner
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
          noteDaemonIncarnationObservedLive(s2, idCrashB)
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
    await s2.ensureRunning()
    // Clean X exits 0, raw probe authenticates A (so activeBefore = A with supersededKeys: [X.key]).
    childX.emit('exit', 0, null)
    watchLaunchedDaemonExit(childMidA, idMidA)
    noteDaemonIncarnationObservedLive(s2, idMidA)
    childMidA.emit('exit', 0, null)
    warnSpy.mockClear()
    const r2 = createCurrentDaemonRespawnHandler(s2, () => idX)
    await expect(r2('stale_bundle')).rejects.toThrow('lease failed after B crash')
    expect(trackMock.mock.calls).toEqual([DIED_EVENT])
    expect(warnSpy).toHaveBeenCalledWith(
      '[daemon] Daemon process died (pid 9023, code 139) — respawning'
    )
    trackMock.mockClear()
    await r2('daemon_died')
    expect(trackMock).not.toHaveBeenCalled()
  })

  it('retains unconfirmed intermediate B rescued by C for late code-139 reconciliation on quit veto and retry', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-reconcile-inter-'))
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
    const dir = mkdtempSync(join(tmpdir(), 'orca-reconcile-lease-kill-'))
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
  })
})
