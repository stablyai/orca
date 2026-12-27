import { realpath } from 'node:fs/promises'
import type { WebContents } from 'electron'
import { canWatchLinkedFolder } from '../../../filesystem/local-file-io/filesystem-symlink-ancestor'
import { windowsFsPathAnyDriveCase } from '../../../wsl/filesystem/wsl-unc-drive-fs-path'
import { beginWatcherInstall } from '../../../workspaces/removal/watcher-removal-gate'

import {
  type LocalWatcherInstallToken,
  WATCHER_TEARDOWN_GRACE_MS,
  watcherLifecycleState
} from '../../../filesystem/local-watchers/filesystem-watcher-lifecycle-state'
import { getLocalWatcherRoot } from '../../../filesystem/local-watchers/filesystem-watcher-paths'
import {
  addCancelledInstallWaiter,
  addInFlightLocalInstallListener,
  addLocalWatchListener,
  clearLocalCapacityRetry,
  clearLocalSetupAttempts,
  forgetCancelledInstallWaiter,
  rememberUnwatchableRoot,
  registerWatcherSenderCleanup,
  takeCancelledInstallWaiter,
  takeLocalCapacityRetryListeners,
  trackDetachedLocalUnsubscribe
} from './filesystem-watcher-listener-lifecycle'
import { cancelLocalBatchFlush } from '../../../filesystem/local-watchers/filesystem-watcher-batch-control'
import { scheduleLocalCapacityRetry } from './filesystem-watcher-local-capacity'
import { installLocalWatcher } from './filesystem-watcher-local-install'
import { undeliveredBatchPayload } from './filesystem-watcher-local-events'
import { isCurrentWatcherSender } from './filesystem-watcher-sender-lifetime'
import { normalizeRuntimePathForComparison } from '#shared/file-access/cross-platform-path'
import type { WatchWorktreeResult } from '#shared/file-watch/watch-worktree-result'
import type { FsChangedPayload } from '#shared/file-watch/filesystem-change-event'
import { publishLocalWatchPause, sendLocalWatchPauseTo } from './filesystem-watcher-pause-state'
import { observeLocalWatcherEvents } from '../../../filesystem/local-watchers/local-watcher-event-observers'
import type { WatchedRoot } from '../../../filesystem/local-watchers/watched-root'

const cancelledInstallWaiters = watcherLifecycleState.cancelledLocalInstallWaiters

observeLocalWatcherEvents({
  onEvents: (reporter, events) => {
    const { key: reporterKey } = getLocalWatcherRoot(reporter.rootPath)
    // A link further along the path can be repointed where nothing watches; the old target's deletes are the only sign.
    if (
      reporter.resolvedPath !== undefined &&
      reporter.resolvedPath !== reporter.rootPath &&
      events.some((event) => event.type === 'delete')
    ) {
      void rewatchIfRetargeted(reporterKey)
    }
    if (watchedRootKeysBelow(reporterKey).length === 0) {
      return
    }
    // Every event type: unlink and relink within one native batch arrives as an update.
    for (const event of events) {
      const key = normalizeRuntimePathForComparison(event.path)
      if (key !== reporterKey && watcherLifecycleState.watchedRoots.has(key)) {
        rewatchRetargetedRoots([key, ...watchedRootKeysBelow(key)])
      }
    }
  },
  // The lost events may include a relink.
  onInterrupted: (reporter) =>
    rewatchRetargetedRoots(watchedRootKeysBelow(getLocalWatcherRoot(reporter.rootPath).key))
})

/** Whether this renderer now listens to the root, waits on its capacity retry, or has nothing. */
export function localWatchResultFor(worktreePath: string, senderId: number): WatchWorktreeResult {
  const { key } = getLocalWatcherRoot(worktreePath)
  if (watcherLifecycleState.watchedRoots.get(key)?.listeners.has(senderId)) {
    return 'watching'
  }
  // Why in-flight too: a capacity retry that already started reinstalling has left the retry queue.
  if (
    watcherLifecycleState.pendingLocalCapacityRetries.get(key)?.listeners.has(senderId) ||
    watcherLifecycleState.inFlightLocalInstalls.get(key)?.listeners.has(senderId)
  ) {
    return 'deferred'
  }
  return 'unavailable'
}

export async function subscribeLocalWatcher(
  worktreePath: string,
  sender: WebContents,
  generation = watcherLifecycleState.localWatcherLifecycleGeneration,
  senderSignal = registerWatcherSenderCleanup(sender)
): Promise<void> {
  if (
    !isCurrentWatcherSender(sender, senderSignal) ||
    watcherLifecycleState.localWatchersClosed ||
    generation !== watcherLifecycleState.localWatcherLifecycleGeneration
  ) {
    return
  }
  const finishInstall = beginWatcherInstall(worktreePath)
  try {
    await subscribeWhileRemovalAllowed(worktreePath, sender, generation, senderSignal)
    // Every subscribe outcome settles here; publish even for a retired sender, whose install may have carried other windows.
    const { key, path } = getLocalWatcherRoot(worktreePath)
    if (isCurrentWatcherSender(sender, senderSignal)) {
      sendLocalWatchPauseTo(key, path, sender)
    } else {
      publishLocalWatchPause(key, path)
    }
  } finally {
    finishInstall()
  }
}

function watchedRootKeysBelow(parentKey: string): string[] {
  const prefix = `${parentKey}/`
  return [...watcherLifecycleState.watchedRoots.keys()].filter((key) => key.startsWith(prefix))
}

function rewatchRetargetedRoots(rootKeys: readonly string[]): void {
  for (const rootKey of rootKeys) {
    void rewatchIfRetargeted(rootKey)
  }
}

/** A native watch stays on the target its root had at install, so a repointed link needs a new one. */
async function rewatchIfRetargeted(rootKey: string): Promise<void> {
  const root = watcherLifecycleState.watchedRoots.get(rootKey)
  if (!root?.resolvedPath) {
    return
  }
  const watchPath = windowsFsPathAnyDriveCase(root.rootPath)
  const target = await realpath(watchPath).catch(() => null)
  if (target === null || target === root.resolvedPath) {
    return
  }
  // Recorded before the size check, so further events for this target do not repeat it.
  root.resolvedPath = target
  // Queued changes happened in the old folder.
  root.batch.events = []
  // Too large: the old watch stays, so repointing the link to a smaller folder is still noticed.
  if (
    (await canWatchLinkedFolder(watchPath, watchPath)) &&
    root.resolvedPath === target &&
    watcherLifecycleState.watchedRoots.get(rootKey) === root
  ) {
    reinstallLocalRoot(rootKey, root)
  }
}

function reinstallLocalRoot(rootKey: string, root: WatchedRoot): void {
  watcherLifecycleState.watchedRoots.delete(rootKey)
  cancelLocalBatchFlush(root)
  const detached = trackDetachedLocalUnsubscribe(rootKey, root)
  scheduleLocalCapacityRetry(
    rootKey,
    root.rootPath,
    root.listeners,
    subscribeLocalWatcher,
    (retry) => {
      void detached.then(retry, retry)
      return () => {}
    }
  )
}

/** A mounted volume can cover the directory an existing native subscription watches. */
export async function rewatchLocalRoot(worktreePath: string): Promise<void> {
  const { key: rootKey } = getLocalWatcherRoot(worktreePath)
  const generation = watcherLifecycleState.localWatcherLifecycleGeneration
  const pending = watcherLifecycleState.pendingLocalInstallPromises.get(rootKey)
  if (pending) {
    await pending.catch(() => {})
  }
  const root = watcherLifecycleState.watchedRoots.get(rootKey)
  if (!root || generation !== watcherLifecycleState.localWatcherLifecycleGeneration) {
    // Missing roots already have their own deferred rewatch.
    return
  }
  reinstallLocalRoot(rootKey, root)
}

async function subscribeWhileRemovalAllowed(
  worktreePath: string,
  sender: WebContents,
  generation: number,
  senderSignal: AbortSignal
): Promise<void> {
  if (
    !isCurrentWatcherSender(sender, senderSignal) ||
    watcherLifecycleState.localWatchersClosed ||
    generation !== watcherLifecycleState.localWatcherLifecycleGeneration
  ) {
    return
  }
  const { key: rootKey, path: rootPath } = getLocalWatcherRoot(worktreePath)
  if (sender.isDestroyed()) {
    return
  }

  if (watcherLifecycleState.unwatchableRoots.has(rootKey)) {
    rememberUnwatchableRoot(rootKey)
    return
  }

  const root = watcherLifecycleState.watchedRoots.get(rootKey)

  const pendingTeardown = watcherLifecycleState.pendingTeardowns.get(rootKey)
  if (pendingTeardown) {
    clearTimeout(pendingTeardown)
    watcherLifecycleState.pendingTeardowns.delete(rootKey)
  }
  const capacityRetryListeners = takeLocalCapacityRetryListeners(rootKey)
  const retrySignals = new Map(
    capacityRetryListeners.map((listener) => [listener.id, registerWatcherSenderCleanup(listener)])
  )

  if (root) {
    for (const listener of capacityRetryListeners) {
      addLocalWatchListener(rootKey, listener)
    }
    addLocalWatchListener(rootKey, sender)
    return
  }

  const pendingInstall = watcherLifecycleState.pendingLocalInstallPromises.get(rootKey)
  if (pendingInstall) {
    const inFlight = watcherLifecycleState.inFlightLocalInstalls.get(rootKey)
    const canJoinInstall = inFlight && !inFlight.abortController.signal.aborted
    if (canJoinInstall) {
      // Another renderer may keep an install alive after one listener unwatches.
      addInFlightLocalInstallListener(inFlight, sender)
      for (const listener of capacityRetryListeners) {
        addInFlightLocalInstallListener(inFlight, listener)
      }
    }
    const waitToken = canJoinInstall
      ? null
      : addCancelledInstallWaiter(cancelledInstallWaiters, rootKey, sender)
    const result = await pendingInstall
    const stillWanted =
      waitToken === null ||
      takeCancelledInstallWaiter(cancelledInstallWaiters, rootKey, sender.id, waitToken)
    const liveCapacityListeners = capacityRetryListeners.filter((listener) =>
      isCurrentWatcherSender(listener, retrySignals.get(listener.id)!)
    )
    const senderIsCurrent = stillWanted && isCurrentWatcherSender(sender, senderSignal)
    if (
      result === 'cancelled' &&
      !canJoinInstall &&
      !watcherLifecycleState.localWatchersClosed &&
      generation === watcherLifecycleState.localWatcherLifecycleGeneration
    ) {
      // Aborted signals cannot revive; new listeners wait for the retired generation before installing.
      if (watcherLifecycleState.pendingLocalInstallPromises.get(rootKey) === pendingInstall) {
        watcherLifecycleState.pendingLocalInstallPromises.delete(rootKey)
      }
      const retryListeners = new Map(
        liveCapacityListeners.map((listener) => [listener.id, listener])
      )
      if (senderIsCurrent) {
        retryListeners.set(sender.id, sender)
      }
      for (const listener of retryListeners.values()) {
        if (!listener.isDestroyed()) {
          await subscribeWhileRemovalAllowed(
            worktreePath,
            listener,
            generation,
            listener === sender ? senderSignal : retrySignals.get(listener.id)!
          )
        }
      }
      return
    }
    if (!inFlight) {
      if (result === 'installed') {
        for (const listener of liveCapacityListeners) {
          addLocalWatchListener(rootKey, listener)
        }
      } else if (result === 'capacity') {
        const retryListeners = new Map(
          liveCapacityListeners.map((listener) => [listener.id, listener])
        )
        if (senderIsCurrent) {
          retryListeners.set(sender.id, sender)
        }
        scheduleLocalCapacityRetry(rootKey, worktreePath, retryListeners, subscribeLocalWatcher)
      }
    }
    if (
      result === 'installed' &&
      watcherLifecycleState.watchedRoots.has(rootKey) &&
      senderIsCurrent &&
      (!inFlight || inFlight.listeners.has(sender.id))
    ) {
      addLocalWatchListener(rootKey, sender)
    }
    return
  }

  const cancelToken: LocalWatcherInstallToken = {
    cancelled: false,
    listeners: new Map(),
    abortController: new AbortController()
  }
  watcherLifecycleState.inFlightLocalInstalls.set(rootKey, cancelToken)
  for (const listener of capacityRetryListeners) {
    addInFlightLocalInstallListener(cancelToken, listener)
  }
  addInFlightLocalInstallListener(cancelToken, sender)
  const installPromise = installLocalWatcher(
    rootKey,
    rootPath,
    worktreePath,
    cancelToken,
    (listeners, waitForRetry) =>
      scheduleLocalCapacityRetry(
        rootKey,
        worktreePath,
        listeners,
        subscribeLocalWatcher,
        waitForRetry
      )
  )
  watcherLifecycleState.pendingLocalInstallPromises.set(rootKey, installPromise)
  try {
    if ((await installPromise) === 'installed') {
      // A relink during the install was reported before this root could match it.
      void rewatchIfRetargeted(rootKey)
    }
  } finally {
    if (watcherLifecycleState.pendingLocalInstallPromises.get(rootKey) === installPromise) {
      watcherLifecycleState.pendingLocalInstallPromises.delete(rootKey)
    }
  }
}

/** With `handOver`, returns the events this sender had queued but not yet received, so a caller moving coverage to another watch keeps them. */
export function unsubscribeLocalWatcher(
  worktreePath: string,
  senderId: number,
  handOver = false
): FsChangedPayload | undefined {
  const { key: rootKey } = getLocalWatcherRoot(worktreePath)
  forgetCancelledInstallWaiter(cancelledInstallWaiters, rootKey, senderId)
  const suspended = watcherLifecycleState.suspendedLocalWatcherListeners.get(rootKey)
  suspended?.listeners.delete(senderId)
  if (suspended?.listeners.size === 0) {
    watcherLifecycleState.suspendedLocalWatcherListeners.delete(rootKey)
  }
  const capacityRetry = watcherLifecycleState.pendingLocalCapacityRetries.get(rootKey)
  if (capacityRetry) {
    capacityRetry.listeners.delete(senderId)
    if (capacityRetry.listeners.size === 0) {
      clearLocalCapacityRetry(rootKey)
    }
  }
  const inFlight = watcherLifecycleState.inFlightLocalInstalls.get(rootKey)
  if (inFlight) {
    inFlight.listeners.delete(senderId)
    inFlight.cancelled = inFlight.listeners.size === 0
    // Last-listener removal also aborts pending native subscription work.
    if (inFlight.cancelled) {
      inFlight.abortController.abort()
      clearLocalSetupAttempts(rootKey)
    }
  }

  const root = watcherLifecycleState.watchedRoots.get(rootKey)
  if (!root) {
    return undefined
  }

  const undelivered =
    root.listeners.delete(senderId) && handOver ? undeliveredBatchPayload(root) : undefined

  // Grace teardown lets rapid workspace switches reuse native watchers.
  if (root.listeners.size === 0) {
    if (root.batch.timer) {
      clearTimeout(root.batch.timer)
      // Clear retired handles so grace-window re-subscribe arms a fresh timer.
      root.batch.timer = null
    }
    // Duplicate unwatch calls must not overwrite and leak existing grace timers.
    if (watcherLifecycleState.pendingTeardowns.has(rootKey)) {
      return undelivered
    }

    const teardownTimer = setTimeout(() => {
      watcherLifecycleState.pendingTeardowns.delete(rootKey)
      const currentRoot = watcherLifecycleState.watchedRoots.get(rootKey)
      if (!currentRoot || currentRoot.listeners.size > 0) {
        return
      }
      void trackDetachedLocalUnsubscribe(rootKey, currentRoot)
      cancelLocalBatchFlush(currentRoot)
      watcherLifecycleState.watchedRoots.delete(rootKey)
    }, WATCHER_TEARDOWN_GRACE_MS)

    watcherLifecycleState.pendingTeardowns.set(rootKey, teardownTimer)
  }
  return undelivered
}
