import { access, chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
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
import { clearHostQuitPending, markHostQuitPending } from '../startup/quit/host-shutdown-state'
import {
  bunAotCliEnabledMarkerPath,
  bunAotDisabledAfterFailureMarkerPath,
  bunAotRuntimeBundledPath,
  bunAotRuntimeInstallPath
} from './bun-aot-runtime-download'
import { setInstalledBunAotRuntimePath } from '../../shared/runtime/desktop-bun-aot-runtime'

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

  it('removes an empty launcher root after channel pruning without deleting unrelated entries', async () => {
    const userDataPath = await mkdtemp(join(tmpdir(), 'bun-aot-prune-'))
    dirs.push(userDataPath)
    const root = join(userDataPath, 'runtime', 'bun-aot')
    const stale = join(root, '1.4.315')
    const next = join(root, '1.4.316-rc.1')
    const unknown = join(root, '1.4.314')
    const prune = (): Promise<void> =>
      pruneBunAotRuntimes({ userDataPath, keepVersions: new Set(), pruneChannel: 'stable' })

    await mkdir(next, { recursive: true })
    await writeFile(unknown, 'not a runtime directory')
    await mkdir(stale)
    await prune()
    expect(await exists(stale)).toBe(false)
    expect(await exists(next)).toBe(true)
    expect(await exists(unknown)).toBe(true)

    await rm(next, { recursive: true })
    await rm(unknown)
    await mkdir(stale)
    await prune()
    expect(await exists(root)).toBe(false)
    await mkdir(root)
    await prune()
    expect(await exists(root)).toBe(false)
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

  it('prefers bundled binary over userData and pauses the version after daemon fallback', async () => {
    const root = await mkdtemp(join(tmpdir(), 'bun-aot-breaker-'))
    dirs.push(root)
    const userDataPath = join(root, 'user-data')
    const resourcesPath = join(root, 'resources')
    const appVersion = '1.4.316'
    const bundledPath = bunAotRuntimeBundledPath(resourcesPath)
    if (!bundledPath) {
      throw new Error('Expected bundled path for absolute resourcesPath')
    }
    const downloadedPath = bunAotRuntimeInstallPath(userDataPath, appVersion)
    await mkdir(dirname(downloadedPath), { recursive: true })
    await writeFile(downloadedPath, 'downloaded-binary', { mode: 0o755 })
    await writeFile(`${downloadedPath}.libsqlite3.dylib`, '')
    await mkdir(join(resourcesPath, 'runtime', 'bun-aot'), { recursive: true })
    await writeFile(bundledPath, 'bundled-binary')
    await writeFile(`${bundledPath}.libsqlite3.dylib`, '')
    if (process.platform !== 'win32') {
      // Non-executable bundled files must fall back to a usable downloaded copy.
      await chmod(bundledPath, 0o644)
      const nonExecBoot = await initializeInstalledBunAotRuntime({
        enabled: true,
        userDataPath,
        appVersion,
        resourcesPath,
        enrollment: 'rollout',
        trackBoot: false
      })
      expect(nonExecBoot).toEqual({ active: true, bundled: false, disabledAfterFailure: false })
      await chmod(bundledPath, 0o755)
    }

    const boot = await initializeInstalledBunAotRuntime({
      enabled: true,
      userDataPath,
      appVersion,
      resourcesPath,
      enrollment: 'rollout',
      trackBoot: false
    })
    expect(boot).toEqual({ active: true, bundled: true, disabledAfterFailure: false })

    const manager = new BunAotRuntimeManager(userDataPath, appVersion, { resourcesPath })
    let autoDisabledReason: string | null = null
    const lifecycle = createBunAotRuntimeLifecycleController({
      userDataPath,
      appVersion,
      resourcesPath,
      bundled: true,
      isEnabled: () => true,
      manager,
      onAutoDisabled: (reason) => {
        autoDisabledReason = reason
      }
    })
    lifecycle.onBootInitialized(true)

    // Single daemon fallback does not trip the breaker; two consecutive failures do.
    recordBunAotFallback('daemon', 'launch_failed')
    expect(autoDisabledReason).toBeNull()
    recordBunAotFallback('daemon', 'launch_failed')
    expect(autoDisabledReason).toBe('daemon_launch_failed')
    lifecycle.dispose()

    const markerPath = bunAotDisabledAfterFailureMarkerPath(userDataPath, appVersion)
    await expect.poll(() => exists(markerPath)).toBe(true)

    const nextBoot = await initializeInstalledBunAotRuntime({
      enabled: true,
      userDataPath,
      appVersion,
      resourcesPath,
      enrollment: 'rollout',
      trackBoot: false
    })
    expect(nextBoot).toEqual({ active: false, bundled: false, disabledAfterFailure: true })

    // Next version starts fresh without being blocked by the prior version's circuit breaker.
    const upgradedBoot = await initializeInstalledBunAotRuntime({
      enabled: true,
      userDataPath,
      appVersion: '1.4.317',
      resourcesPath,
      enrollment: 'rollout',
      trackBoot: false
    })
    expect(upgradedBoot).toEqual({ active: true, bundled: true, disabledAfterFailure: false })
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
    expect(windowed.recordFailure('scanner', 'ready_timeout').tripped).toBe(false)
    now = 6 * 60_000
    expect(windowed.recordFailure('scanner', 'ready_timeout').tripped).toBe(false)
    now = 11 * 60_000
    expect(windowed.recordFailure('scanner', 'ready_timeout').tripped).toBe(false)
    now = 12 * 60_000
    expect(windowed.recordFailure('scanner', 'ready_timeout').tripped).toBe(true)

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
    expect(twoStrike.recordFailure('scanner', 'ready_timeout').tripped).toBe(false)
    now += FALLBACK_CIRCUIT_BREAKER_WINDOW_MS + 1
    expect(twoStrike.recordFailure('scanner', 'ready_timeout').tripped).toBe(false)

    lifecycle.dispose()
    activeLifecycle.dispose()
  })
})
