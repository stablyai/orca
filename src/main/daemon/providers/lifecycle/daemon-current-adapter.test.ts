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
import { createOutOfProcessLauncher } from '../../launch/daemon-out-of-process-launcher'
import {
  attributeNextDaemonReplacement,
  takeAttributedDaemonReplacement
} from '../../launch/daemon-replacement-attribution'
import { DaemonCrashLoopError, DaemonRespawnThrottle } from '../../launch/daemon-respawn-throttle'
import { DaemonSpawner } from '../../launch/daemon-spawner'
import { createCurrentDaemonRespawnHandler } from './daemon-current-adapter'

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
    takeAttributedDaemonReplacement()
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
        return { shutdown: async () => {} }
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
    expect(spawner.getHandle()).not.toBeNull()
    expect(trackMock).toHaveBeenCalledTimes(1)

    // New live daemon dies -> emits a second died_respawn.
    await respawn('daemon_died')
    expect(trackMock).toHaveBeenCalledTimes(2)
  })

  it('defers died_respawn and exit-record consumption when a live death hits crash-loop throttle until admitted', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-current-adapter-throttle-'))
    dirs.push(dir)
    let nowMs = 10_000
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const spawner = new DaemonSpawner({
        runtimeDir: dir,
        respawnThrottle: new DaemonRespawnThrottle({
          maxAttempts: 1,
          windowMs: 60_000,
          now: () => nowMs
        }),
        launcher: async () => ({ shutdown: async () => {} })
      })

      await spawner.ensureRunning()
      const respawn = createCurrentDaemonRespawnHandler(spawner)

      // Record child exit for the live daemon before throttle rejects immediate respawn.
      const fakeChild = new EventEmitter()
      watchLaunchedDaemonExit(fakeChild, 4242)
      fakeChild.emit('exit', 1, null)
      warnSpy.mockClear()

      await expect(respawn('daemon_died')).rejects.toBeInstanceOf(DaemonCrashLoopError)
      await expect(respawn('daemon_died')).rejects.toBeInstanceOf(DaemonCrashLoopError)
      expect(trackMock).not.toHaveBeenCalled()
      expect(warnSpy).not.toHaveBeenCalled()

      // Window expires: admitted launch consumes the pending death + exit record and emits once.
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

  it('clears pending replacement attribution when a replacement respawn is throttled or does not consume it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-current-adapter-attr-'))
    dirs.push(dir)
    let nowMs = 20_000
    const spawner = new DaemonSpawner({
      runtimeDir: dir,
      respawnThrottle: new DaemonRespawnThrottle({
        maxAttempts: 1,
        windowMs: 60_000,
        now: () => nowMs
      }),
      launcher: async () => ({ shutdown: async () => {} })
    })

    await spawner.ensureRunning()
    const respawn = createCurrentDaemonRespawnHandler(spawner)

    // Throttled intentional replacement must not emit died_respawn or leak attribution.
    await expect(respawn('stale_bundle')).rejects.toBeInstanceOf(DaemonCrashLoopError)
    expect(takeAttributedDaemonReplacement()).toBeNull()
    expect(trackMock).not.toHaveBeenCalled()

    // Even once admitted against a custom launcher that does not read the OOP global,
    // the sync finally clears the attribution so it cannot leak to an unrelated launch.
    nowMs += 60_000
    await respawn('stale_bundle')
    expect(takeAttributedDaemonReplacement()).toBeNull()
    expect(trackMock).not.toHaveBeenCalled()

    // An aborted OOP launch consumes attribution before throwing so it never leaks to the next start.
    const ac = new AbortController()
    ac.abort(new Error('aborted'))
    attributeNextDaemonReplacement('unhealthy_resolver')
    const oopLauncher = createOutOfProcessLauncher(dir)
    await expect(
      oopLauncher(join(dir, 'd.sock'), join(dir, 'd.tok'), undefined, undefined, ac.signal)
    ).rejects.toThrow('aborted')
    expect(takeAttributedDaemonReplacement()).toBeNull()
  })
})
