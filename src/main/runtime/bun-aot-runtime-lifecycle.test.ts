import { access, chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  createBunAotRuntimeLifecycleController,
  pruneBunAotRuntimes
} from './bun-aot-runtime-lifecycle'
import { initializeInstalledBunAotRuntime, BunAotRuntimeManager } from './bun-aot-runtime-manager'
import { recordBunAotFallback, resetBunAotRuntimeHealthForTests } from './bun-aot-runtime-health'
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
    await mkdir(join(resourcesPath, 'runtime', 'bun-aot'), { recursive: true })
    await writeFile(bundledPath, 'bundled-binary')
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
    await writeFile(nextBin, 'next-binary')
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

    // After tripping and resetting the breaker (manual retry), subsequent fallbacks trip again.
    recordBunAotFallback('daemon', 'launch_failed')
    expect(trips).toEqual(['daemon_launch_failed'])
    activeLifecycle.resetCircuitBreaker()
    recordBunAotFallback('backend', 'startup_failed')
    recordBunAotFallback('backend', 'startup_failed')
    expect(trips).toEqual(['daemon_launch_failed', 'backend_startup_failed'])

    lifecycle.dispose()
    activeLifecycle.dispose()
  })
})
