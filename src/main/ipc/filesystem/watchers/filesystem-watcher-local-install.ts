import { stat } from 'node:fs/promises'
import {
  isUnavailablePathError,
  watchForPathAvailability
} from '../../../filesystem/path-availability-watch'
import { parseWslPath } from '../../../wsl/filesystem/unc-path-access'
import { windowsFsPathAnyDriveCase } from '../../../wsl/filesystem/wsl-unc-drive-fs-path'
import { wslBridgeDistroOfPath } from '../../../wsl/host-lifecycle/wsl-bridge-offline'
import type { WatchedRoot } from './filesystem-watched-root'
import { WatcherChildCapacityError } from '../watcher-process/child-lifecycle/parcel-watcher-child-registry'
import {
  isWatcherCrashFuseFailure,
  isWatcherProcessFailure,
  WATCHER_ROOT_DELETED
} from '../watcher-process/parcel-watcher-process-failure'
import type {
  LocalWatcherInstallResult,
  LocalWatcherInstallToken
} from './filesystem-watcher-lifecycle-state'
import { watcherLifecycleState } from './filesystem-watcher-lifecycle-state'
import { createLocalWatcher } from './filesystem-watcher-local-events'
import {
  registerWatcherSenderCleanup,
  rememberUnwatchableRoot,
  retainLocalWatcherPhysicalFailure,
  trackDetachedLocalUnsubscribe
} from './filesystem-watcher-listener-lifecycle'
import { cancelLocalBatchFlush } from './filesystem-watcher-batch-control'
import {
  waitForWatcherCrashFuseCooldown,
  type WaitForLocalWatcherRetry
} from './filesystem-watcher-local-capacity'
import { deferUntilWslDistroRunning } from '../../../wsl/discovery/wsl-background-distro-gate'
import { blockedWslDistroForPath } from '../../../wsl/filesystem/wsl-unc-access-gate'

export async function installLocalWatcher(
  rootKey: string,
  rootPath: string,
  worktreePath: string,
  cancelToken: LocalWatcherInstallToken,
  scheduleRetry: (
    listeners: Map<number, Electron.WebContents>,
    waitForRetry?: WaitForLocalWatcherRetry
  ) => void
): Promise<LocalWatcherInstallResult> {
  const waitForDistro =
    (distro: string): WaitForLocalWatcherRetry =>
    (retry) =>
      deferUntilWslDistroRunning(distro, `fs-watch:${rootKey}`, () => void retry())
  // Watching never runs in a WSL distro. A project opened through the retired bridge (a
  // `\\wsl.localhost` folder, or a drive mapped to one) is offline: no probe, no 9P stat, no
  // wsl.exe, and nothing waits to retry it. A distro's drive mount is a Windows folder, watched
  // through its drive (`C:\x`) with events reported in the requested spelling.
  const watchPath = windowsFsPathAnyDriveCase(rootPath)
  if (
    process.platform === 'win32' &&
    (wslBridgeDistroOfPath(worktreePath) || parseWslPath(watchPath))
  ) {
    rememberUnwatchableRoot(rootKey)
    return 'unavailable'
  }
  const waitForRoot: WaitForLocalWatcherRetry = (retry) =>
    watchForPathAvailability(
      watchPath,
      () => void retry(),
      (stats) => stats.isDirectory()
    )
  let root: WatchedRoot
  try {
    // A drive letter mapped into a distro serves its reads over 9P: wait for that distro to run.
    const blocked = await blockedWslDistroForPath(watchPath)
    if (blocked) {
      scheduleRetry(cancelToken.listeners, waitForDistro(blocked.distro))
      return 'capacity'
    }
    try {
      const s = await stat(watchPath)
      if (!s.isDirectory()) {
        console.warn(`[filesystem-watcher] not a directory: ${rootKey}`)
        rememberUnwatchableRoot(rootKey)
        return 'unavailable'
      }
    } catch (error) {
      if (isUnavailablePathError(error)) {
        scheduleRetry(cancelToken.listeners, waitForRoot)
        return 'capacity'
      }
      console.warn(`[filesystem-watcher] cannot stat root: ${rootKey}`)
      rememberUnwatchableRoot(rootKey)
      return 'unavailable'
    }

    try {
      root = await createLocalWatcher(
        rootKey,
        rootPath,
        cancelToken.abortController.signal,
        (listeners, error) => {
          if (!watcherLifecycleState.localWatchersClosed) {
            if (error.message === WATCHER_ROOT_DELETED) {
              scheduleRetry(listeners, waitForRoot)
              return true
            }
            if (isWatcherCrashFuseFailure(error)) {
              scheduleRetry(listeners, waitForWatcherCrashFuseCooldown)
              return true
            }
          }
          return false
        },
        watchPath
      )
    } catch (error) {
      // Retain physical ownership if setup failed before the child proved exit.
      retainLocalWatcherPhysicalFailure(rootKey, error)
      if (cancelToken.cancelled) {
        if (isWatcherProcessFailure(error) && error.code === 'process_unavailable') {
          throw error
        }
        return 'cancelled'
      }
      // Capacity failures are retryable when a child exits, not permanently unwatchable roots.
      if (error instanceof WatcherChildCapacityError) {
        scheduleRetry(cancelToken.listeners)
        return 'capacity'
      }
      // Native subscribe can fail after the initial stat if the drive unmounts during setup.
      const rootUnavailable =
        (error instanceof Error && error.message === WATCHER_ROOT_DELETED) ||
        (isWatcherProcessFailure(error) &&
          error.code === 'subscribe_failed' &&
          (await stat(watchPath).then((s) => !s.isDirectory(), isUnavailablePathError)))
      if (cancelToken.cancelled) {
        return 'cancelled'
      }
      if (rootUnavailable) {
        scheduleRetry(cancelToken.listeners, waitForRoot)
        return 'capacity'
      }
      if (isWatcherCrashFuseFailure(error)) {
        scheduleRetry(cancelToken.listeners, waitForWatcherCrashFuseCooldown)
        return 'capacity'
      }
      rememberUnwatchableRoot(rootKey)
      return 'unavailable'
    }
  } finally {
    if (watcherLifecycleState.inFlightLocalInstalls.get(rootKey) === cancelToken) {
      watcherLifecycleState.inFlightLocalInstalls.delete(rootKey)
    }
  }

  const liveListeners = new Map(
    Array.from(cancelToken.listeners.entries()).filter(([, listener]) => !listener.isDestroyed())
  )
  if (cancelToken.cancelled || liveListeners.size === 0) {
    cancelLocalBatchFlush(root)
    void trackDetachedLocalUnsubscribe(rootKey, root)
    return 'cancelled'
  }

  root.listeners = liveListeners
  watcherLifecycleState.watchedRoots.set(rootKey, root)
  for (const listener of liveListeners.values()) {
    registerWatcherSenderCleanup(listener)
  }
  return 'installed'
}
