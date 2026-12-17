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
  clearHostQuitPending,
  markHostQuitPending
} from '../../../startup/quit/host-shutdown-state'
import {
  clearDaemonExitRecords,
  takeLastDaemonExit,
  watchLaunchedDaemonExit
} from '../../launch/daemon-exit-record'
import { createPreservedDaemonHandle } from '../../launch/daemon-preserved-handle'
import { DaemonCrashLoopError, DaemonRespawnThrottle } from '../../launch/daemon-respawn-throttle'
import { DaemonSpawner, type DaemonProcessHandle } from '../../launch/daemon-spawner'
import type { DaemonEndpointIdentity } from '../../protocol/daemon-hello-protocol'
import {
  createCurrentDaemonRespawnHandler,
  reconcilePendingDeathsOnRestartCommit
} from './daemon-current-adapter'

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

  it('flushes pending death immediately on quit veto and on manual restart commit', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-death-veto-'))
    dirs.push(dir)
    const idA = id(8001, 1_000, 'veto-A')
    const idB = id(8002, 2_000, 'veto-B')
    let cur = idA
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const spawner = new DaemonSpawner({
        runtimeDir: dir,
        respawnThrottle: new DaemonRespawnThrottle({ maxAttempts: 10, windowMs: 60_000 }),
        launcher: async () => ({
          launchNonce: cur.launchNonce,
          observedIdentity: cur,
          shutdown: async () => {}
        })
      })
      await spawner.ensureRunning()
      const respawn = createCurrentDaemonRespawnHandler(spawner, () => idA)

      markHostQuitPending()
      cur = idB
      await respawn('daemon_died')
      expect(trackMock).not.toHaveBeenCalled()

      // Vetoing quit flushes A's pending death immediately without waiting for B to die.
      clearHostQuitPending()
      await Promise.resolve()
      await Promise.resolve()
      expect(trackMock).toHaveBeenCalledTimes(1)

      // Manual restart commit flushes an already-dead throttled incarnation immediately.
      trackMock.mockClear()
      let nowMs = 5_000
      const throttledSpawner = new DaemonSpawner({
        runtimeDir: dir,
        respawnThrottle: new DaemonRespawnThrottle({
          maxAttempts: 1,
          windowMs: 60_000,
          now: () => nowMs
        }),
        launcher: async () => ({
          launchNonce: cur.launchNonce,
          observedIdentity: cur,
          shutdown: async () => {}
        })
      })
      cur = idA
      await throttledSpawner.ensureRunning()
      const throttledRespawn = createCurrentDaemonRespawnHandler(throttledSpawner, () => idA)
      await expect(throttledRespawn('daemon_died')).rejects.toBeInstanceOf(DaemonCrashLoopError)
      expect(trackMock).not.toHaveBeenCalled()
      nowMs += 60_000
      cur = idB
      await throttledSpawner.ensureRunning()
      reconcilePendingDeathsOnRestartCommit(throttledSpawner)
      expect(trackMock).toHaveBeenCalledTimes(1)
    } finally {
      warnSpy.mockRestore()
    }
  })

  it('reconciles preflight-proven intentional stops on spawn failure and preserves unstopped B handle when auth is stale', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-death-preflight-'))
    dirs.push(dir)
    const idA = id(8101, 1_000, 'pre-A')
    const idB = id(8102, 2_000, 'pre-B')
    let mode: 'start-A' | 'stop-A-fail-spawn' | 'start-B' | 'fail-before-stop' | 'start-C' =
      'start-A'
    const idC = id(8103, 3_000, 'pre-C')
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const spawner = new DaemonSpawner({
        runtimeDir: dir,
        respawnThrottle: new DaemonRespawnThrottle({ maxAttempts: 10, windowMs: 60_000 }),
        launcher: async (_s, _t, _p, _n, _sig, _owner, _cancel, _reason, onIncumbentReplaced) => {
          if (mode === 'stop-A-fail-spawn') {
            onIncumbentReplaced?.(idA)
            throw new Error('child spawn failed after idle stop')
          }
          if (mode === 'fail-before-stop') {
            throw new Error('preflight failed before stopping B')
          }
          const cur = mode === 'start-A' ? idA : mode === 'start-B' ? idB : idC
          return { launchNonce: cur.launchNonce, observedIdentity: cur, shutdown: async () => {} }
        }
      })
      await spawner.ensureRunning()
      const respawn = createCurrentDaemonRespawnHandler(spawner, () => idA)

      // Intentional replacement stops A (notifying onIncumbentReplaced) then fails child spawn:
      // retry via daemon_died must emit 0 died_respawn (A was already counted as replaced).
      mode = 'stop-A-fail-spawn'
      await expect(respawn('stale_bundle')).rejects.toThrow('child spawn failed')
      mode = 'start-B'
      await respawn('daemon_died')
      expect(trackMock).not.toHaveBeenCalled()

      // Now B is live (sole observed handle; auth is STILL pinned to retired A!).
      // Intentional replacement fails BEFORE stopping B, clearing spawner.handle:
      // B's later real death must STILL be observed and emitted once!
      mode = 'fail-before-stop'
      await expect(respawn('stale_bundle')).rejects.toThrow('preflight failed')
      expect(spawner.getHandle()).toBeNull()
      mode = 'start-C'
      await respawn('daemon_died')
      expect(trackMock).toHaveBeenCalledTimes(1)
    } finally {
      warnSpy.mockRestore()
    }
  })

  it('revives transiently unreachable survivors, serializes concurrent lease transfer, ignores older auth behind pending B, and guards exit records against PID reuse', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-death-revive-'))
    dirs.push(dir)
    const pidPath = join(dir, 'daemon.pid')
    const idA = id(8201, 1_000, 'rev-A')
    const idB = id(8202, 2_000, 'rev-B')
    const leaseB = vi.fn()
    const gate = Promise.withResolvers<void>()
    let step: 'A' | 'fail' | 'adopt-A' | 'B-gated' | 'C' = 'A'
    const idC = id(8203, 3_000, 'rev-C')
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const spawner = new DaemonSpawner({
        runtimeDir: dir,
        respawnThrottle: new DaemonRespawnThrottle({ maxAttempts: 10, windowMs: 60_000 }),
        launcher: async (): Promise<DaemonProcessHandle> => {
          if (step === 'fail') {
            throw new Error('transient hello timeout')
          }
          if (step === 'adopt-A') {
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
          const cur = step === 'A' ? idA : idC
          return { launchNonce: cur.launchNonce, observedIdentity: cur, shutdown: async () => {} }
        }
      })
      await spawner.ensureRunning()
      const respawn = createCurrentDaemonRespawnHandler(spawner, () => idA)

      // A transiently fails recovery (emits 1), then is re-adopted alive -> revived!
      step = 'fail'
      await expect(respawn('daemon_died')).rejects.toThrow('transient hello timeout')
      expect(trackMock).toHaveBeenCalledTimes(1)
      step = 'adopt-A'
      await respawn('daemon_died')
      expect(trackMock).toHaveBeenCalledTimes(1)

      // Now two concurrent respawns race on A's real death -> serialized so B's lease is NOT lost!
      step = 'B-gated'
      const first = respawn('daemon_died')
      const second = respawn('daemon_died')
      gate.resolve()
      const firstLease = await first
      expect(firstLease).toBe(leaseB)
      step = 'C'
      await second
      expect(trackMock).toHaveBeenCalledTimes(3) // initial fail + revived A real death + B real death

      // Older stale auth A must NOT overwrite or emit alongside newer pending B on throttled retries.
      trackMock.mockClear()
      let nowMs = 10_000
      const throttled = new DaemonSpawner({
        runtimeDir: dir,
        respawnThrottle: new DaemonRespawnThrottle({
          maxAttempts: 1,
          windowMs: 60_000,
          now: () => nowMs
        }),
        launcher: async () => ({
          launchNonce: idB.launchNonce,
          observedIdentity: idB,
          shutdown: async () => {}
        })
      })
      await throttled.ensureRunning()
      const respawnOlder = createCurrentDaemonRespawnHandler(throttled, () => idA)
      await expect(respawnOlder('daemon_died')).rejects.toBeInstanceOf(DaemonCrashLoopError)
      await expect(respawnOlder('daemon_died')).rejects.toBeInstanceOf(DaemonCrashLoopError)
      nowMs += 60_000
      await respawnOlder('daemon_died')
      expect(trackMock).toHaveBeenCalledTimes(1)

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
})
