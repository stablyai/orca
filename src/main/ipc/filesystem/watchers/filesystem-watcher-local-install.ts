import { realpath, stat } from 'node:fs/promises'
import { canWatchLinkedFolder } from '../../../filesystem/local-file-io/filesystem-symlink-ancestor'
import {
  isUnavailablePathError,
  watchForPathAvailability
} from '../../../filesystem/path-availability-watch'
import { isWslPath } from '../../../wsl/filesystem/unc-path-access'
import { onWslBridgeBackOnline } from '../../../wsl/host-lifecycle/wsl-bridge-back-online'
import { wslBridgeOfflineDistroOfPath } from '../../../wsl/host-lifecycle/wsl-bridge-offline'
import { WATCHER_IGNORE_DIRS } from '../../../../shared/file-watch/watcher-ignore-dirs'
import { RUNTIME_FILE_WATCH_MAX_SETUP_ATTEMPTS } from '../../../../shared/file-watch/runtime-file-watch-limits'
import type { WatchedRoot } from '../../../filesystem/local-watchers/watched-root'
import { WatcherChildCapacityError } from '../../../filesystem/watcher-process/child-lifecycle/parcel-watcher-child-registry'
import {
  isWatcherCrashFuseFailure,
  isWatcherProcessFailure,
  isWatcherSubscribeTimeoutFailure,
  isWatcherWatchLimitFailure,
  WATCHER_ROOT_DELETED
} from '../../../filesystem/watcher-process/parcel-watcher-process-failure'
import type {
  LocalWatcherInstallResult,
  LocalWatcherInstallToken
} from '../../../filesystem/local-watchers/filesystem-watcher-lifecycle-state'
import {
  UNWATCHABLE_ROOT_CACHE_MAX,
  watcherLifecycleState
} from '../../../filesystem/local-watchers/filesystem-watcher-lifecycle-state'
import { isFilesystemDriveRoot } from '../../../filesystem/local-watchers/filesystem-watcher-paths'
import { createLocalWatcher, scheduleLocalBatchFlush } from './filesystem-watcher-local-events'
import {
  clearLocalSetupAttempts,
  registerWatcherSenderCleanup,
  rememberUnwatchableRoot,
  retainLocalWatcherPhysicalFailure,
  trackDetachedLocalUnsubscribe
} from './filesystem-watcher-listener-lifecycle'
import { noteLocalWatchErrored } from './filesystem-watcher-pause-state'
import { cancelLocalBatchFlush } from '../../../filesystem/local-watchers/filesystem-watcher-batch-control'
import {
  waitForLocalWatcherCooldown,
  waitForWatcherCrashFuseCooldown,
  type WaitForLocalWatcherRetry
} from './filesystem-watcher-local-capacity'
import { crashFuseCooldownMs } from '../../../filesystem/watcher-process/parcel-watcher-crash-fuse'
import { setBoundedMapEntry } from '../../../runtime/repositories/remote-fetch-cache'
import {
  noteWslDistroMayHaveStopped,
  deferUntilWslDistroRunning
} from '../../../wsl/discovery/wsl-background-distro-gate'
import { blockedWslDistroForPath } from '../../../wsl/filesystem/wsl-unc-access-gate'

function countConsecutiveFailure(attemptsByRoot: Map<string, number>, rootKey: string): number {
  const attempts = (attemptsByRoot.get(rootKey) ?? 0) + 1
  setBoundedMapEntry(attemptsByRoot, rootKey, attempts, UNWATCHABLE_ROOT_CACHE_MAX)
  return attempts
}

function consumeSubscribeTimeoutRetry(rootKey: string): boolean {
  const { localSubscribeTimeoutAttempts } = watcherLifecycleState
  if (
    countConsecutiveFailure(localSubscribeTimeoutAttempts, rootKey) >=
    RUNTIME_FILE_WATCH_MAX_SETUP_ATTEMPTS
  ) {
    localSubscribeTimeoutAttempts.delete(rootKey)
    return false
  }
  return true
}

// Why escalate: each retry re-crawls the root and spends the user's whole inotify budget, starving other apps' watches.
function waitAfterWatchLimit(rootKey: string): WaitForLocalWatcherRetry {
  const attempts = countConsecutiveFailure(watcherLifecycleState.localWatchLimitAttempts, rootKey)
  return waitForLocalWatcherCooldown(crashFuseCooldownMs(attempts - 1))
}

/** False when the path came back leading to another folder that is too large to watch unasked. */
async function canRewatchReturnedRoot(rootPath: string, formerTarget?: string): Promise<boolean> {
  // Why the former target when missing: the retry then waits for the path again.
  const target = await realpath(rootPath).catch(() => formerTarget)
  return target === formerTarget || canWatchLinkedFolder(rootPath, rootPath)
}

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
  const waitForRoot: WaitForLocalWatcherRetry = (retry) =>
    watchForPathAvailability(
      rootPath,
      () => void retry(),
      (stats) => stats.isDirectory()
    )
  const waitForDeletedRoot: WaitForLocalWatcherRetry = (retry, resync) =>
    watchForPathAvailability(
      rootPath,
      () =>
        void canRewatchReturnedRoot(rootPath, root.watchedPath).then((canRewatch) =>
          // The retry stays queued: the Explorer drops it, while an open tab or a workspace here asks again.
          canRewatch ? retry() : resync.run({ linkTooLarge: true })
        ),
      (stats) => stats.isDirectory()
    )
  const wslPath = isWslPath(worktreePath)
  let root: WatchedRoot
  try {
    // An offline bridge project is never watched: no probe, no 9P stat, no WSL watcher.
    // Inside the try: the finally must clear the in-flight install, or the result stays
    // "deferred" and no pause is published.
    if (wslBridgeOfflineDistroOfPath(worktreePath)) {
      scheduleRetry(cancelToken.listeners, (retry) => onWslBridgeBackOnline(() => void retry()))
      return 'capacity'
    }
    if (isFilesystemDriveRoot(rootPath)) {
      console.warn(`[filesystem-watcher] refusing recursive watch on filesystem root: ${rootKey}`)
      rememberUnwatchableRoot(rootKey)
      return 'unavailable'
    }
    // The stat and the watcher spawn would both boot a stopped distro; wait for it to run instead.
    const blocked = await blockedWslDistroForPath(worktreePath)
    if (blocked) {
      scheduleRetry(cancelToken.listeners, waitForDistro(blocked.distro))
      return 'capacity'
    }
    try {
      const s = await stat(rootPath)
      if (wslPath) {
        const { clearWslRootStatRetry } = await import('./filesystem-watcher-wsl-root-stat-retry')
        clearWslRootStatRetry(rootKey)
      }
      if (!s.isDirectory()) {
        console.warn(`[filesystem-watcher] not a directory: ${rootKey}`)
        rememberUnwatchableRoot(rootKey)
        return 'unavailable'
      }
    } catch (error) {
      if (!wslPath && isUnavailablePathError(error)) {
        scheduleRetry(cancelToken.listeners, waitForRoot)
        return 'capacity'
      }
      // A distro just started may not serve its share yet: retry a few times before giving up.
      const retryWslRoot = wslPath
        ? (await import('./filesystem-watcher-wsl-root-stat-retry')).nextWslRootStatRetry(rootKey)
        : null
      if (retryWslRoot) {
        scheduleRetry(cancelToken.listeners, retryWslRoot)
        return 'capacity'
      }
      console.warn(`[filesystem-watcher] cannot stat root: ${rootKey}`)
      rememberUnwatchableRoot(rootKey)
      return 'unavailable'
    }

    if (!wslPath && !(await watcherLifecycleState.canWatchRoot(rootPath))) {
      // Why not unwatchable: a folder project added here later is still watched.
      noteLocalWatchErrored(rootKey, rootPath, cancelToken.listeners)
      return 'unavailable'
    }

    try {
      // Run WSL snapshots inside the distro so shutdown kills them; native Windows uses Parcel.
      root = wslPath
        ? await (
            await import('./filesystem-watcher-wsl')
          ).createWslWatcher(
            rootKey,
            worktreePath,
            {
              ignoreDirs: WATCHER_IGNORE_DIRS,
              scheduleBatchFlush: scheduleLocalBatchFlush,
              watchedRoots: watcherLifecycleState.watchedRoots,
              onUnexpectedStop: (stoppedRoot, distro) => {
                noteWslDistroMayHaveStopped(distro)
                scheduleRetry(stoppedRoot.listeners, waitForDistro(distro))
              }
            },
            cancelToken.abortController.signal
          )
        : await createLocalWatcher(
            rootKey,
            rootPath,
            cancelToken.abortController.signal,
            (listeners, error) => {
              if (!watcherLifecycleState.localWatchersClosed) {
                if (error.message === WATCHER_ROOT_DELETED) {
                  scheduleRetry(listeners, waitForDeletedRoot)
                  return true
                }
                if (isWatcherCrashFuseFailure(error)) {
                  scheduleRetry(listeners, waitForWatcherCrashFuseCooldown)
                  return true
                }
                if (isWatcherWatchLimitFailure(error)) {
                  scheduleRetry(listeners, waitAfterWatchLimit(rootKey))
                  return true
                }
                if (isWatcherSubscribeTimeoutFailure(error)) {
                  if (consumeSubscribeTimeoutRetry(rootKey)) {
                    scheduleRetry(listeners, waitForWatcherCrashFuseCooldown)
                    return true
                  }
                  rememberUnwatchableRoot(rootKey)
                }
              }
              return false
            }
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
      if (!wslPath) {
        // Native subscribe can fail after the initial stat if the drive unmounts during setup.
        const rootUnavailable =
          (error instanceof Error && error.message === WATCHER_ROOT_DELETED) ||
          (isWatcherProcessFailure(error) &&
            error.code === 'subscribe_failed' &&
            (await stat(rootPath).then((s) => !s.isDirectory(), isUnavailablePathError)))
        if (cancelToken.cancelled) {
          return 'cancelled'
        }
        if (rootUnavailable) {
          scheduleRetry(cancelToken.listeners, waitForRoot)
          return 'capacity'
        }
      }
      if (isWatcherCrashFuseFailure(error)) {
        // WSL has no crash fuse to wait on.
        if (isWslPath(worktreePath)) {
          return 'unavailable'
        }
        scheduleRetry(cancelToken.listeners, waitForWatcherCrashFuseCooldown)
        return 'capacity'
      }
      if (!wslPath && isWatcherWatchLimitFailure(error)) {
        scheduleRetry(cancelToken.listeners, waitAfterWatchLimit(rootKey))
        return 'capacity'
      }
      if (
        !wslPath &&
        isWatcherSubscribeTimeoutFailure(error) &&
        consumeSubscribeTimeoutRetry(rootKey)
      ) {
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
  clearLocalSetupAttempts(rootKey)
  watcherLifecycleState.watchedRoots.set(rootKey, root)
  for (const listener of liveListeners.values()) {
    registerWatcherSenderCleanup(listener)
  }
  return 'installed'
}
