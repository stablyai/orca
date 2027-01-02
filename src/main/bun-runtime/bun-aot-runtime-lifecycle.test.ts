import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  createBunAotRuntimeLifecycleController,
  pruneBunAotRuntimes
} from './bun-aot-runtime-lifecycle'
import { initializeInstalledBunAotRuntime, BunAotRuntimeManager } from './bun-aot-runtime-manager'
import {
  recordBunAotChildPreReadyFault,
  recordBunAotFallback,
  recordBunAotStartupFailure,
  registerBunAotStartupChild,
  resetBunAotRuntimeHealthForTests,
  setBunAotRuntimeHealthSink,
  startBunAotHelperHealthProbe,
  type BunAotRuntimeHealthPayload
} from './bun-aot-runtime-health'
import {
  BunAotCircuitBreaker,
  classifyDaemonBunAotFailure,
  FALLBACK_CIRCUIT_BREAKER_WINDOW_MS
} from './bun-aot-circuit-breaker'
import { clearHostQuitPending, markHostQuitPending } from '../host/host-shutdown-state'
import {
  bunAotCliEnabledMarkerPath,
  bunAotDisabledAfterFailureMarkerPath,
  bunAotRuntimeInstallPath
} from './bun-aot-runtime-download'
import {
  DAEMON_JIT_HELPERS,
  setInstalledBunAotRuntimePath
} from '#shared/runtime/desktop-bun-aot-runtime'
import { daemonJitSelection, prepareStagedBunAotHelpers } from './bun-aot-staged-rollout'
import { watchBunDaemonCrashes } from '../daemon/launch/bun-daemon-crash'
import { readBunDaemonRuns, startBunDaemonRun } from '../daemon/launch/bun-daemon-run-record'
import { readSystemBootId } from '../system/system-boot'

async function exists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

describe('pruneBunAotRuntimes', () => {
  const dirs: string[] = []

  afterEach(async () => {
    while (dirs.length > 0) {
      const dir = dirs.pop()
      if (dir) {
        await rm(dir, { recursive: true, force: true })
      }
    }
  })

  it('prunes stale versions and keeps active, newest staged, and live terminal/relay daemon pinned versions', async () => {
    const userDataPath = await mkdtemp(join(tmpdir(), 'bun-aot-prune-'))
    dirs.push(userDataPath)
    const root = join(userDataPath, 'runtime', 'bun-aot')
    const daemonDir = join(userDataPath, 'daemon')
    const relayDir = join(daemonDir, 'relay')
    const oldDeadDir = join(root, '1.4.300')
    const oldTerminalPinnedDir = join(root, '1.4.302')
    const oldRelayPinnedDir = join(root, '1.4.303')
    const activeDir = join(root, '1.4.305')
    const olderStagedDir = join(root, '1.4.306')
    const newestStagedDir = join(root, '1.4.307')
    for (const dir of [
      oldDeadDir,
      oldTerminalPinnedDir,
      oldRelayPinnedDir,
      activeDir,
      olderStagedDir,
      newestStagedDir,
      relayDir
    ]) {
      await mkdir(dir, { recursive: true })
    }
    await writeFile(join(oldDeadDir, 'orca-runtime'), 'old-dead')
    await writeFile(join(oldTerminalPinnedDir, 'orca-runtime'), 'old-terminal-pinned')
    await writeFile(join(oldRelayPinnedDir, 'orca-runtime'), 'old-relay-pinned')
    await writeFile(join(activeDir, 'orca-runtime'), 'active')
    await writeFile(join(activeDir, 'orca-runtime.download.tmp'), 'partial')
    await writeFile(join(olderStagedDir, 'orca-runtime'), 'older-staged')
    await writeFile(join(newestStagedDir, 'orca-runtime'), 'newest-staged')
    await writeFile(
      join(daemonDir, 'daemon-v74.pid'),
      JSON.stringify({ pid: 424242, appVersion: '1.4.302' })
    )
    await writeFile(
      join(relayDir, 'daemon-v74.pid'),
      JSON.stringify({ pid: 434343, appVersion: '1.4.303' })
    )

    await pruneBunAotRuntimes({
      userDataPath,
      keepVersions: new Set(['1.4.305']),
      keepNewerThanVersion: '1.4.305',
      pruneTempFiles: true,
      isPidAlive: (pid) => pid === 424242 || pid === 434343
    })

    expect(await exists(oldDeadDir)).toBe(false)
    expect(await exists(join(oldTerminalPinnedDir, 'orca-runtime'))).toBe(true)
    expect(await exists(join(oldRelayPinnedDir, 'orca-runtime'))).toBe(true)
    expect(await exists(join(activeDir, 'orca-runtime'))).toBe(true)
    expect(await exists(join(activeDir, 'orca-runtime.download.tmp'))).toBe(false)
    expect(await exists(olderStagedDir)).toBe(false)
    expect(await exists(join(newestStagedDir, 'orca-runtime'))).toBe(true)

    // Opting out preserves live daemon/relay pinned versions, then reclaims root once both exit.
    await pruneBunAotRuntimes({
      userDataPath,
      keepVersions: new Set(),
      isPidAlive: (pid) => pid === 434343
    })
    expect(await exists(oldTerminalPinnedDir)).toBe(false)
    expect(await exists(join(oldRelayPinnedDir, 'orca-runtime'))).toBe(true)
    expect(await exists(activeDir)).toBe(false)

    await pruneBunAotRuntimes({
      userDataPath,
      keepVersions: new Set(),
      isPidAlive: () => false
    })
    expect(await exists(root)).toBe(false)
  })
})

describe('Bun AOT bundled resolution and failure circuit breaker', () => {
  const dirs: string[] = []

  afterEach(async () => {
    setInstalledBunAotRuntimePath(null)
    resetBunAotRuntimeHealthForTests()
    while (dirs.length > 0) {
      const dir = dirs.pop()
      if (dir) {
        await rm(dir, { recursive: true, force: true })
      }
    }
  })

  it('preserves failure markers across paused boots, resets breaker on retry, and revokes prestaged CLI markers on kill switch', async () => {
    const root = await mkdtemp(join(tmpdir(), 'bun-aot-safety-'))
    dirs.push(root)
    const userDataPath = join(root, 'user-data')
    const appVersion = '1.4.316'
    const nextVersion = '1.4.317'
    const markerPath = bunAotDisabledAfterFailureMarkerPath(userDataPath, appVersion)
    const staleDir = join(userDataPath, 'runtime', 'bun-aot', '1.4.300')
    await mkdir(dirname(markerPath), { recursive: true })
    await mkdir(staleDir, { recursive: true })
    await writeFile(markerPath, 'daemon_launch_failed\n')
    await writeFile(join(staleDir, 'orca-runtime'), 'stale')

    // Booting with Bun disabled skips failure-marker disk I/O while pruning still preserves the marker.
    const pausedBoot = await initializeInstalledBunAotRuntime({
      enabled: false,
      userDataPath,
      appVersion,
      trackBoot: false
    })
    expect(pausedBoot).toEqual({ active: false, bundled: false, disabledAfterFailure: false })

    const manager = new BunAotRuntimeManager(userDataPath, appVersion)
    const trips: string[] = []
    const lifecycle = createBunAotRuntimeLifecycleController({
      userDataPath,
      appVersion,
      disabledAfterFailure: pausedBoot.disabledAfterFailure,
      isEnabled: () => false,
      manager,
      onAutoDisabled: (reason) => trips.push(reason)
    })
    lifecycle.onBootInitialized(false)
    // Wait until pruning actually runs (deleting the stale sibling) before asserting marker preservation.
    await expect.poll(() => exists(staleDir)).toBe(false)
    expect(await exists(markerPath)).toBe(true)

    // Prestaging for an update writes .cli-enabled; a live kill switch must revoke it.
    const nextBin = bunAotRuntimeInstallPath(userDataPath, nextVersion)
    await mkdir(join(userDataPath, 'runtime', 'bun-aot', nextVersion), { recursive: true })
    await writeFile(nextBin, 'next-binary', { mode: 0o755 })
    await writeFile(`${nextBin}.libsqlite3.dylib`, '')
    let enabled = true
    const activeLifecycle = createBunAotRuntimeLifecycleController({
      userDataPath,
      appVersion,
      isEnabled: () => enabled,
      manager,
      onAutoDisabled: (reason) => trips.push(reason)
    })
    activeLifecycle.onBootInitialized(true)
    await activeLifecycle.prestageForUpdate(nextVersion)
    const nextCliMarker = bunAotCliEnabledMarkerPath(userDataPath, nextVersion)
    expect(await exists(nextCliMarker)).toBe(true)

    enabled = false
    activeLifecycle.handleKillSwitch()
    await expect.poll(() => exists(nextCliMarker)).toBe(false)

    // Per-role isolation, readiness reset, rolling window, quit suppression, and diagnostic telemetry.
    const events: BunAotRuntimeHealthPayload[] = []
    setBunAotRuntimeHealthSink({
      isEnabled: () => true,
      track: (payload) => {
        events.push(payload)
        return true
      }
    })
    recordBunAotStartupFailure('scanner', 'ready_timeout', { elapsedMs: 5001 })
    recordBunAotStartupFailure('backend', 'exit_before_ready', { elapsedMs: 120, exitCode: 1 })
    expect(trips).toEqual([])
    expect(events).toEqual([
      expect.objectContaining({
        runtime_mode: 'bun_aot',
        child_role: 'scanner',
        fallback_reason: 'ready_timeout',
        failure_ms: 5001
      }),
      expect.objectContaining({
        runtime_mode: 'bun_aot',
        child_role: 'backend',
        fallback_reason: 'exit_before_ready',
        failure_ms: 120,
        exit_code: 1
      })
    ])
    expect(events.every((event) => event.ready_ms === undefined)).toBe(true)

    // Validated readiness clears that role's failure streak.
    startBunAotHelperHealthProbe('backend', true).markReady()
    recordBunAotStartupFailure('backend', 'exit_before_ready', { exitCode: 1 })
    expect(trips).toEqual([])

    // Electron scanner pre-ready faults emit baseline diagnostics without tripping the Bun AOT breaker.
    const electronEventsStart = events.length
    const electronChild1 = {}
    const electronChild2 = {}
    registerBunAotStartupChild(electronChild1, 'scanner', 'electron_node')
    registerBunAotStartupChild(electronChild2, 'scanner', 'electron_node')
    recordBunAotChildPreReadyFault(electronChild1, 'ready_timeout', { elapsedMs: 15_004 })
    recordBunAotChildPreReadyFault(electronChild2, 'ready_timeout', { elapsedMs: 15_009 })
    expect(trips).toEqual([])
    expect(events.slice(electronEventsStart)).toEqual([
      {
        runtime_mode: 'electron_node',
        child_role: 'scanner',
        fallback_reason: 'ready_timeout',
        failure_ms: 15_004
      },
      {
        runtime_mode: 'electron_node',
        child_role: 'scanner',
        fallback_reason: 'ready_timeout',
        failure_ms: 15_009
      }
    ])

    // Pending host quit ignores startup failures so teardown cannot trip the breaker.
    markHostQuitPending()
    try {
      recordBunAotStartupFailure('backend', 'exit_before_ready', { exitCode: 1 })
      expect(trips).toEqual([])
    } finally {
      clearHostQuitPending()
    }

    // Two consecutive daemon fallbacks trip; reset allows subsequent consecutive failures to trip.
    recordBunAotFallback('daemon', 'startup_timeout')
    expect(trips).toEqual([])
    recordBunAotFallback('daemon', 'startup_timeout')
    expect(trips).toEqual(['daemon_startup_timeout'])
    activeLifecycle.resetCircuitBreaker()
    recordBunAotFallback('backend', 'failed_orcad_instance_lock_unreadable')
    recordBunAotFallback('backend', 'failed_orcad_instance_lock_unreadable')
    expect(trips).toEqual([
      'daemon_startup_timeout',
      'backend_failed_orcad_instance_lock_unreadable'
    ])

    // True rolling window expires only old timestamps and supports arbitrary thresholds.
    let now = 0
    const windowed = new BunAotCircuitBreaker({ threshold: 3, now: () => now })
    expect(windowed.recordFailure('backend', 'ready_timeout').tripped).toBe(false)
    now = 6 * 60_000
    expect(windowed.recordFailure('backend', 'ready_timeout').tripped).toBe(false)
    now = 11 * 60_000
    expect(windowed.recordFailure('backend', 'ready_timeout').tripped).toBe(false)
    now = 12 * 60_000
    expect(windowed.recordFailure('backend', 'ready_timeout').tripped).toBe(true)

    // Daemon failure classification ignores stderr text so "timed out" in stderr never masks exit codes.
    expect(
      classifyDaemonBunAotFailure(
        new Error(
          'Daemon exited during startup with code 37\nDaemon stderr (tail):\noperation timed out'
        )
      )
    ).toEqual({ reason: 'exit_before_ready', exitCode: 37 })

    // Default 2-strike window still expires failures separated by more than the rolling window.
    now = 1_000
    const twoStrike = new BunAotCircuitBreaker({ now: () => now })
    expect(twoStrike.recordFailure('backend', 'ready_timeout').tripped).toBe(false)
    now += FALLBACK_CIRCUIT_BREAKER_WINDOW_MS + 1
    expect(twoStrike.recordFailure('backend', 'ready_timeout').tripped).toBe(false)

    lifecycle.dispose()
    activeLifecycle.dispose()
  })

  it('uses Node after one crash of the terminal daemon, but not after a stop or a reboot', async () => {
    const userDataPath = await mkdtemp(join(tmpdir(), 'bun-daemon-crash-'))
    dirs.push(userDataPath)
    const runtimeDir = join(userDataPath, 'daemon')
    await mkdir(runtimeDir)
    const helper = DAEMON_JIT_HELPERS[process.platform]!
    await writeFile(
      join(userDataPath, 'bun-aot-staged-helpers-policy-stable.json'),
      JSON.stringify({ revision: 1, helpers: { [helper]: { rolloutPercent: 0 } } })
    )
    const startApp = (appVersion = '1.4.325') =>
      prepareStagedBunAotHelpers({
        userDataPath,
        appVersion,
        resourcesPath: undefined,
        isPackaged: true,
        enrollment: 'opt_in',
        bucket: null,
        isOptedOut: () => false
      })
    const launchAfter = async (): Promise<string> => {
      await (await watchBunDaemonCrashes(runtimeDir, false)).beforeSpawn(null)
      return daemonJitSelection()
    }
    const startDaemon = async (
      launchNonce: string,
      bootId: string | null,
      appVersion = '1.4.325'
    ) => {
      const [socketPath, tokenPath] = [`/s-${launchNonce}`, `/t-${launchNonce}`]
      const child = spawn(
        process.execPath,
        ['-e', 'setInterval(() => {}, 1000)', 'daemon-entry', socketPath, tokenPath],
        { stdio: 'ignore' }
      )
      await once(child, 'spawn')
      if (process.platform === 'linux') {
        // Linux can report spawn before the helper's command line is populated.
        try {
          await expect
            .poll(() => readFile(`/proc/${child.pid}/cmdline`, 'utf8'))
            .toContain('daemon-entry')
        } catch (error) {
          child.kill('SIGKILL')
          throw error
        }
      }
      const run = startBunDaemonRun(runtimeDir, {
        launchNonce,
        pid: child.pid!,
        startedAtMs: 1,
        bootId,
        socketPath,
        tokenPath,
        appVersion
      })
      await run?.saved
      if (process.platform === 'win32') {
        await expect
          .poll(async () => (await readBunDaemonRuns(runtimeDir))[0]?.windowsLogonId)
          .toBeTruthy()
      }
      const kill = async () => {
        child.kill('SIGKILL')
        await once(child, 'exit')
      }
      return { run, kill }
    }
    const bootId = await readSystemBootId()
    await startApp()

    const stopped = await startDaemon('stopped', bootId)
    expect(await launchAfter()).toBe('on')
    stopped.run?.end()
    await stopped.kill()
    expect(await launchAfter()).toBe('on')

    const rebooted = await startDaemon('rebooted', 'another-boot')
    await rebooted.kill()
    expect(await launchAfter()).toBe('on')
    expect(await readBunDaemonRuns(runtimeDir)).toEqual([])

    const crashed = await startDaemon('crashed', bootId)
    await crashed.kill()
    // Found only after an update, whose version may hold the fix.
    await startApp('1.4.326')
    expect(await launchAfter()).toBe('on')
    await startApp()
    expect(daemonJitSelection()).toBe('failed')

    await startApp('1.4.326')
    const crashedAgain = await startDaemon('crashed-again', bootId, '1.4.326')
    await crashedAgain.kill()
    expect(await launchAfter()).toBe('failed')
    await startApp('1.4.326')
    expect(daemonJitSelection()).toBe('failed')
  })

  it('ends Bun for one app version only at the second daemon start in a row without an answer', async () => {
    const userDataPath = await mkdtemp(join(tmpdir(), 'bun-daemon-slow-'))
    dirs.push(userDataPath)
    const helper = DAEMON_JIT_HELPERS[process.platform]!
    await writeFile(
      join(userDataPath, 'bun-aot-staged-helpers-policy-stable.json'),
      JSON.stringify({ revision: 1, helpers: { [helper]: { rolloutPercent: 0 } } })
    )
    const rows: BunAotRuntimeHealthPayload[] = []
    const isMarked = (version: string) =>
      exists(join(userDataPath, 'runtime', 'bun-aot-failures', `${version}.${helper}-unproven`))
    const startApp = async (appVersion: string) => {
      resetBunAotRuntimeHealthForTests()
      setBunAotRuntimeHealthSink({
        isEnabled: () => true,
        track: (row) => {
          rows.push(row)
          return true
        }
      })
      await prepareStagedBunAotHelpers({
        userDataPath,
        appVersion,
        resourcesPath: undefined,
        isPackaged: true,
        enrollment: 'opt_in',
        bucket: null,
        isOptedOut: () => false
      })
    }
    const miss = (missedStart: 'not_started' | 'no_answer') => {
      recordBunAotFallback('jit_daemon', 'launchd_deadline', { missedStart })
      return rows.at(-1)?.failure_counted
    }

    // A start that never got its turn leaves no trace, however often.
    await startApp('1.4.330')
    expect(miss('not_started')).toBe('no')
    await startApp('1.4.330')
    expect(miss('not_started')).toBe('no')
    expect(await isMarked('1.4.330')).toBe(false)

    await startApp('1.4.330')
    expect(miss('no_answer')).toBe('first')
    expect(daemonJitSelection()).toBe('on')
    await expect.poll(() => isMarked('1.4.330')).toBe(true)

    // Another version starts its own count.
    await startApp('1.4.331')
    expect(miss('no_answer')).toBe('first')
    await expect.poll(() => isMarked('1.4.331')).toBe(true)

    // A good start in between clears it.
    await startApp('1.4.331')
    startBunAotHelperHealthProbe('jit_daemon', true, 'terminal').markReady()
    await expect.poll(() => isMarked('1.4.331')).toBe(false)
    expect(rows.at(-1)?.after_slow_start).toBe(true)
    expect(miss('no_answer')).toBe('first')
    expect(daemonJitSelection()).toBe('on')

    await startApp('1.4.330')
    expect(daemonJitSelection()).toBe('on')
    expect(miss('no_answer')).toBe('off')
    expect(daemonJitSelection()).toBe('failed')
    await expect
      .poll(async () => {
        await startApp('1.4.330')
        return daemonJitSelection()
      })
      .toBe('failed')
  })
})
