import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const trackMock = vi.hoisted(() => vi.fn())
vi.mock('../../../telemetry/client', () => ({
  track: trackMock
}))

import { watchLaunchedDaemonExit, takeLastDaemonExit } from '../../launch/daemon-exit-record'
import { DaemonCrashLoopError, DaemonRespawnThrottle } from '../../launch/daemon-respawn-throttle'
import { DaemonSpawner, type DaemonProcessHandle } from '../../launch/daemon-spawner'
import type { DaemonEndpointIdentity } from '../../protocol/daemon-hello-protocol'
import type { DaemonReplaceReason } from '../../../../shared/telemetry/daemon-lifecycle-telemetry'
import {
  createCurrentDaemonAdapter,
  createCurrentDaemonRespawnHandler
} from './daemon-current-adapter'

const EXPECTED_DIED_RESPAWN_EVENT = [
  'daemon_lifecycle',
  {
    transition: 'retired',
    reason: 'died_respawn',
    live_session_count_bucket: 'unknown'
  }
]

describe('createCurrentDaemonRespawnHandler telemetry and attribution invariants', () => {
  const dirs: string[] = []

  afterEach(() => {
    trackMock.mockReset()
    takeLastDaemonExit()
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('emits at most one died_respawn per live daemon death across failed retries and crash-loop throttling', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-current-adapter-'))
    dirs.push(dir)
    let nowMs = 1_000
    let shouldSucceed = true
    let launchCount = 0

    const spawner = new DaemonSpawner({
      runtimeDir: dir,
      respawnThrottle: new DaemonRespawnThrottle({
        maxAttempts: 3,
        windowMs: 60_000,
        now: () => nowMs
      }),
      launcher: async () => {
        launchCount++
        if (!shouldSucceed) {
          throw new Error('spawn failed')
        }
        return { launchNonce: `nonce-${launchCount}`, shutdown: async () => {} }
      }
    })

    // Initial daemon starts (attempt 1 of 3).
    await spawner.ensureRunning()
    const respawn = createCurrentDaemonRespawnHandler(spawner)

    // Daemon dies, and replacement launches keep failing until the throttle blocks respawns.
    shouldSucceed = false
    await expect(respawn('daemon_died')).rejects.toThrow('spawn failed') // attempt 2 -> 1st death emitted
    await expect(respawn('daemon_died')).rejects.toThrow('spawn failed') // attempt 3 -> no live handle, 0 emitted
    // Now throttled for the full 60s window: repeated 6s background polls must NOT emit phantom died_respawn events.
    for (let i = 0; i < 9; i++) {
      nowMs += 6_000
      await expect(respawn('daemon_died')).rejects.toBeInstanceOf(DaemonCrashLoopError)
    }

    expect(launchCount).toBe(3)
    expect(trackMock.mock.calls).toEqual([EXPECTED_DIED_RESPAWN_EVENT])

    // Once the throttle window expires and a replacement fails again, still 0 duplicate died_respawn events.
    nowMs += 6_000
    await expect(respawn('daemon_died')).rejects.toThrow('spawn failed')
    expect(trackMock).toHaveBeenCalledTimes(1)

    // Once a replacement succeeds, a subsequent death of that new live daemon emits again.
    nowMs += 60_000
    shouldSucceed = true
    await respawn('daemon_died')
    expect(spawner.getHandle()?.launchNonce).toBe('nonce-5')
    expect(trackMock).toHaveBeenCalledTimes(1)

    // New live daemon dies -> emits a second died_respawn.
    await respawn('daemon_died')
    expect(trackMock).toHaveBeenCalledTimes(2)
  })

  it('defers died_respawn and filters exit records by expected primary PID across crash-loop throttling', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-current-adapter-throttle-'))
    dirs.push(dir)
    let nowMs = 10_000
    let seq = 0
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const spawner = new DaemonSpawner({
        runtimeDir: dir,
        respawnThrottle: new DaemonRespawnThrottle({
          maxAttempts: 1,
          windowMs: 60_000,
          now: () => nowMs
        }),
        launcher: async () => {
          seq++
          return { launchNonce: `primary-${seq}`, shutdown: async () => {} }
        }
      })

      await spawner.ensureRunning()
      const authIdentity: DaemonEndpointIdentity = {
        pid: 4242,
        startedAtMs: 1_000,
        launchNonce: 'primary-1'
      }
      const respawn = createCurrentDaemonRespawnHandler(spawner, () => authIdentity)

      // A relay exit (different PID) must not be blamed on primary PID 4242.
      const relayChild = new EventEmitter()
      watchLaunchedDaemonExit(relayChild, 9999)
      relayChild.emit('exit', 137, null)
      expect(takeLastDaemonExit(undefined, 4242)).toBeNull()
      // Unconsumed relay record is still available for its own PID.
      expect(takeLastDaemonExit(undefined, 9999)?.pid).toBe(9999)

      // Record primary child exit before throttle rejects immediate respawn.
      const primaryChild = new EventEmitter()
      watchLaunchedDaemonExit(primaryChild, 4242)
      primaryChild.emit('exit', 1, null)
      warnSpy.mockClear()

      await expect(respawn('daemon_died')).rejects.toBeInstanceOf(DaemonCrashLoopError)
      await expect(respawn('daemon_died')).rejects.toBeInstanceOf(DaemonCrashLoopError)
      expect(trackMock).not.toHaveBeenCalled()
      expect(warnSpy).not.toHaveBeenCalled()

      // Window expires: admitted launch consumes the pending death + matching PID exit record once.
      nowMs += 60_000
      await respawn('daemon_died')
      expect(trackMock.mock.calls).toEqual([EXPECTED_DIED_RESPAWN_EVENT])
      expect(warnSpy).toHaveBeenCalledWith(
        '[daemon] Daemon process died (pid 4242, code 1) — respawning'
      )
    } finally {
      warnSpy.mockRestore()
    }
  })

  it('does not emit died_respawn when re-adopting the same live survivor or on pre-aborted launches', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-current-adapter-survivor-'))
    dirs.push(dir)
    let mode: 'adopt-same' | 'abort' | 'replace' = 'adopt-same'
    const spawner = new DaemonSpawner({
      runtimeDir: dir,
      respawnThrottle: new DaemonRespawnThrottle({ maxAttempts: 10, windowMs: 60_000 }),
      launcher: async (): Promise<DaemonProcessHandle> => {
        if (mode === 'abort') {
          const err = new Error('aborted')
          err.name = 'AbortError'
          throw err
        }
        if (mode === 'adopt-same') {
          return { adopted: true, launchNonce: 'survivor-1', shutdown: async () => {} }
        }
        return { launchNonce: 'replacement-2', shutdown: async () => {} }
      }
    })

    await spawner.ensureRunning()
    const respawn = createCurrentDaemonRespawnHandler(spawner)

    // Two transient hello timeouts that re-adopt the exact same survivor must emit 0 deaths.
    await respawn('daemon_died')
    await respawn('daemon_died')
    expect(trackMock).not.toHaveBeenCalled()

    // An aborted respawn during quit must neither emit nor lose the pending death.
    mode = 'abort'
    await expect(respawn('daemon_died')).rejects.toThrow('aborted')
    expect(trackMock).not.toHaveBeenCalled()

    // Once quit is vetoed and a real replacement launches, the death is emitted once.
    mode = 'replace'
    await respawn('daemon_died')
    expect(trackMock.mock.calls).toEqual([EXPECTED_DIED_RESPAWN_EVENT])
  })

  it('forwards replaceReason directly per launch, keeps live handle on throttled replacement, and observes deaths via authenticated identity', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-current-adapter-replace-'))
    dirs.push(dir)
    let nowMs = 20_000
    const observedReasons: (DaemonReplaceReason | undefined)[] = []
    let failLaunch = false
    let seq = 0

    const spawner = new DaemonSpawner({
      runtimeDir: dir,
      respawnThrottle: new DaemonRespawnThrottle({
        maxAttempts: 1,
        windowMs: 60_000,
        now: () => nowMs
      }),
      launcher: async (_s, _t, _p, _n, _sig, _owner, _cancel, replaceReason) => {
        observedReasons.push(replaceReason)
        if (failLaunch) {
          throw new Error('replacement failed')
        }
        seq++
        return { launchNonce: `live-${seq}`, shutdown: async () => {} }
      }
    })

    const info = await spawner.ensureRunning()
    let authIdentity: DaemonEndpointIdentity | null = {
      pid: 7001,
      startedAtMs: 1_000,
      launchNonce: 'live-1'
    }
    const respawn = createCurrentDaemonRespawnHandler(spawner, () => authIdentity)

    // Throttled intentional replacement must preserve the live handle and NOT call launcher.
    await expect(respawn('stale_bundle')).rejects.toBeInstanceOf(DaemonCrashLoopError)
    expect(spawner.getHandle()?.launchNonce).toBe('live-1')
    expect(observedReasons).toEqual([undefined])

    // Admitted intentional replacement forwards `stale_bundle` directly to launcher.
    nowMs += 60_000
    failLaunch = true
    await expect(respawn('stale_bundle')).rejects.toThrow('replacement failed')
    expect(observedReasons).toEqual([undefined, 'stale_bundle'])
    expect(spawner.getHandle()).toBeNull()

    // Even with handle cleared after failed replacement, direct authenticated identity still
    // records a subsequent real death when the live daemon actually dies.
    nowMs += 60_000
    failLaunch = false
    await respawn('daemon_died')
    expect(observedReasons).toEqual([undefined, 'stale_bundle', undefined])
    expect(trackMock.mock.calls).toEqual([EXPECTED_DIED_RESPAWN_EVENT])

    // Verify real createCurrentDaemonAdapter wires cleanly without throwing.
    authIdentity = { pid: 7002, startedAtMs: 2_000, launchNonce: 'live-2' }
    const adapter = createCurrentDaemonAdapter(spawner, info, dir, join(dir, 'history'))
    adapter.dispose()
  })

  it('guards DaemonSpawner.ensureRunning against synchronous reentry inside launcher', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-spawner-reentry-'))
    dirs.push(dir)
    let launchCalls = 0
    let reentrantPromise: Promise<unknown> | null = null
    let spawner!: DaemonSpawner

    spawner = new DaemonSpawner({
      runtimeDir: dir,
      respawnThrottle: new DaemonRespawnThrottle({ maxAttempts: 5, windowMs: 60_000 }),
      launcher: () => {
        launchCalls++
        if (launchCalls === 1) {
          reentrantPromise = spawner.ensureRunning()
        }
        return Promise.resolve({ launchNonce: 'once', shutdown: async () => {} })
      }
    })

    const first = await spawner.ensureRunning()
    const second = await reentrantPromise
    expect(launchCalls).toBe(1)
    expect(second).toEqual(first)
  })
})
