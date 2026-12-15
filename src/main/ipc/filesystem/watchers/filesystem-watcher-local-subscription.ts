import type { WebContents } from 'electron'
import { beginWatcherInstall } from '../../../workspaces/removal/watcher-removal-gate'

import {
  type LocalWatcherInstallToken,
  WATCHER_TEARDOWN_GRACE_MS,
  watcherLifecycleState
} from './filesystem-watcher-lifecycle-state'
import {
  getLocalWatcherRoot,
  isDocumentWatcherKey,
  rememberDocumentWatcherEntryPath
} from './filesystem-watcher-paths'
import {
  addCancelledInstallWaiter,
  addInFlightLocalInstallListener,
  addLocalWatchListener,
  clearLocalCapacityRetry,
  forgetCancelledInstallWaiter,
  rememberUnwatchableRoot,
  registerWatcherSenderCleanup,
  takeCancelledInstallWaiter,
  takeLocalCapacityRetryListeners,
  trackDetachedLocalUnsubscribe
} from './filesystem-watcher-listener-lifecycle'
import { cancelLocalBatchFlush } from './filesystem-watcher-batch-control'
import { scheduleLocalCapacityRetry } from './filesystem-watcher-local-capacity'
import { installLocalWatcher } from './filesystem-watcher-local-install'
import { undeliveredBatchPayload } from './filesystem-watcher-local-events'
import { isCurrentWatcherSender } from './filesystem-watcher-sender-lifetime'
import type { WatchWorktreeResult } from '../../../../shared/file-watch/watch-worktree-result'
import type { FsChangedPayload } from '../../../../shared/file-watch/filesystem-change-event'
import { publishLocalWatchPause, sendLocalWatchPauseTo } from './filesystem-watcher-pause-state'

const cancelledInstallWaiters = watcherLifecycleState.cancelledLocalInstallWaiters

const isLiveGeneration = (sender: WebContents, signal: AbortSignal, generation: number): boolean =>
  isCurrentWatcherSender(sender, signal) &&
  !watcherLifecycleState.localWatchersClosed &&
  generation === watcherLifecycleState.localWatcherLifecycleGeneration

/** Whether this renderer now listens to the root, waits on its capacity retry, or has nothing. */
export function localWatchResultFor(
  worktreePath: string,
  senderId: number,
  documentPath?: string
): WatchWorktreeResult {
  const { key } = getLocalWatcherRoot(worktreePath, documentPath)
  if (watcherLifecycleState.watchedRoots.get(key)?.listeners.has(senderId)) {
    return 'watching'
  }
  // Why in-flight too: a capacity retry that already started reinstalling has left the retry queue.
  return watcherLifecycleState.pendingLocalCapacityRetries.get(key)?.listeners.has(senderId) ||
    watcherLifecycleState.inFlightLocalInstalls.get(key)?.listeners.has(senderId)
    ? 'deferred'
    : 'unavailable'
}

export async function subscribeLocalWatcher(
  worktreePath: string,
  sender: WebContents,
  generation = watcherLifecycleState.localWatcherLifecycleGeneration,
  senderSignal = registerWatcherSenderCleanup(sender),
  documentPath?: string
): Promise<void> {
  if (!isLiveGeneration(sender, senderSignal, generation)) {
    return
  }
  const target = getLocalWatcherRoot(worktreePath, documentPath)
  const finishInstall = beginWatcherInstall(target.documentPath ?? worktreePath)
  try {
    await subscribeWhileRemovalAllowed(worktreePath, sender, generation, senderSignal, documentPath)
    // Every subscribe outcome settles here; publish even for a retired sender, whose install may have carried other windows.
    const pausePath = target.documentPath ?? target.path
    if (isCurrentWatcherSender(sender, senderSignal)) {
      sendLocalWatchPauseTo(target.key, pausePath, sender)
    } else {
      publishLocalWatchPause(target.key, pausePath)
    }
  } finally {
    finishInstall()
  }
}

export { rewatchLocalRootAfterRemount } from './filesystem-watcher-local-removal'

async function subscribeWhileRemovalAllowed(
  worktreePath: string,
  sender: WebContents,
  generation: number,
  senderSignal: AbortSignal,
  documentPath?: string
): Promise<void> {
  if (!isLiveGeneration(sender, senderSignal, generation) || sender.isDestroyed()) {
    return
  }
  const target = getLocalWatcherRoot(worktreePath, documentPath)
  const { key: rootKey, path: rootPath } = target
  const retrySubscribe = (path: string, listener: WebContents): Promise<void> =>
    subscribeLocalWatcher(path, listener, undefined, undefined, target.documentPath)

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
    if (waitToken !== null) {
      const waiters = cancelledInstallWaiters.get(rootKey)
      if (waiters) {
        rememberDocumentWatcherEntryPath(waiters, target.documentPath)
      }
    }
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
            listener === sender ? senderSignal : retrySignals.get(listener.id)!,
            target.documentPath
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
        scheduleLocalCapacityRetry(
          rootKey,
          worktreePath,
          retryListeners,
          retrySubscribe,
          undefined,
          target.documentPath
        )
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
  rememberDocumentWatcherEntryPath(cancelToken, target.documentPath)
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
        retrySubscribe,
        waitForRetry,
        target.documentPath
      ),
    target.documentPath && target.documentBasename
      ? { documentPath: target.documentPath, basename: target.documentBasename }
      : undefined
  )
  watcherLifecycleState.pendingLocalInstallPromises.set(rootKey, installPromise)
  try {
    await installPromise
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
  handOver = false,
  documentPath?: string
): FsChangedPayload | undefined {
  const { key: rootKey } = getLocalWatcherRoot(worktreePath, documentPath)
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
      watcherLifecycleState.localSubscribeTimeoutAttempts.delete(rootKey)
    }
  }

  const root = watcherLifecycleState.watchedRoots.get(rootKey)
  if (!root) {
    return undefined
  }

  const undelivered =
    root.listeners.delete(senderId) && handOver ? undeliveredBatchPayload(root) : undefined

  if (root.listeners.size === 0) {
    if (root.batch.timer) {
      clearTimeout(root.batch.timer)
      // Clear retired handles so grace-window re-subscribe arms a fresh timer.
      root.batch.timer = null
    }
    // Single-document shallow subscriptions release immediately on last consumer without idle retention.
    if (isDocumentWatcherKey(rootKey)) {
      void trackDetachedLocalUnsubscribe(rootKey, root)
      cancelLocalBatchFlush(root)
      watcherLifecycleState.watchedRoots.delete(rootKey)
      return undelivered
    }
    // Duplicate unwatch calls must not overwrite and leak existing grace timers.
    if (watcherLifecycleState.pendingTeardowns.has(rootKey)) {
      return undelivered
    }

    // Grace teardown lets rapid workspace switches reuse native recursive watchers.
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
