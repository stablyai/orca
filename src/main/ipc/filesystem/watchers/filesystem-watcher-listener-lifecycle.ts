import type { WebContents } from 'electron'
import { isWatcherProcessFailure } from '../watcher-process/parcel-watcher-process-failure'
import type { WatchedRoot } from './filesystem-watcher-wsl'
import {
  type CancelledInstallWaiter,
  type CancelledInstallWaiters,
  type LocalWatcherInstallToken,
  UNWATCHABLE_ROOT_CACHE_MAX,
  watcherLifecycleState
} from './filesystem-watcher-lifecycle-state'
import { cancelLocalBatchFlush } from './filesystem-watcher-batch-control'
import { forgetLocalWatchPauseState } from './filesystem-watcher-pause-state'
import { isDocumentWatcherKey } from './filesystem-watcher-paths'
import { captureWatcherSenderLifetime } from './filesystem-watcher-sender-lifetime'

export function rememberUnwatchableRoot(rootKey: string): void {
  const { unwatchableRoots } = watcherLifecycleState
  // Bound failed-path history as deleted worktrees churn through unique roots.
  unwatchableRoots.delete(rootKey)
  unwatchableRoots.add(rootKey)
  while (unwatchableRoots.size > UNWATCHABLE_ROOT_CACHE_MAX) {
    const oldest = unwatchableRoots.keys().next().value
    if (oldest === undefined) {
      break
    }
    unwatchableRoots.delete(oldest)
  }
}

export function retainLocalWatcherPhysicalFailure(rootKey: string, error: unknown): void {
  if (!isWatcherProcessFailure(error) || !error.physicalExit) {
    return
  }
  watcherLifecycleState.failedLocalUnsubscribes.set(rootKey, error)
  void error.physicalExit.then(() => {
    if (watcherLifecycleState.failedLocalUnsubscribes.get(rootKey) === error) {
      watcherLifecycleState.failedLocalUnsubscribes.delete(rootKey)
    }
  })
}

export function trackDetachedLocalUnsubscribe(rootKey: string, root: WatchedRoot): Promise<void> {
  const rootUnsubscribes =
    watcherLifecycleState.pendingLocalUnsubscribesByRoot.get(rootKey) ?? new Set<Promise<void>>()
  watcherLifecycleState.pendingLocalUnsubscribesByRoot.set(rootKey, rootUnsubscribes)
  const unsubscribePromise = Promise.resolve()
    .then(() => root.subscription.unsubscribe())
    .finally(() => {
      watcherLifecycleState.pendingLocalUnsubscribes.delete(unsubscribePromise)
      rootUnsubscribes.delete(unsubscribePromise)
      if (rootUnsubscribes.size === 0) {
        watcherLifecycleState.pendingLocalUnsubscribesByRoot.delete(rootKey)
      }
    })
  watcherLifecycleState.pendingLocalUnsubscribes.add(unsubscribePromise)
  rootUnsubscribes.add(unsubscribePromise)
  // Handle background rejection while preserving failure for destructive cleanup.
  void unsubscribePromise.catch((error: unknown) => {
    if (!watcherLifecycleState.abandonedLocalUnsubscribes.has(unsubscribePromise)) {
      retainLocalWatcherPhysicalFailure(rootKey, error)
    }
    console.error(`[filesystem-watcher] unsubscribe error for ${rootKey}:`, error)
  })
  return unsubscribePromise
}

/** Exclude late timed-out drain failures from later removal attempts. */
export function abandonLocalUnsubscribes(promises: Iterable<Promise<void>>): void {
  for (const promise of promises) {
    watcherLifecycleState.abandonedLocalUnsubscribes.add(promise)
  }
}

export function addInFlightLocalInstallListener(
  token: LocalWatcherInstallToken,
  sender: WebContents
): void {
  if (sender.isDestroyed() || token.abortController.signal.aborted) {
    return
  }
  token.listeners.set(sender.id, sender)
  token.cancelled = false
  registerWatcherSenderCleanup(sender)
}

function cleanupInFlightLocalInstallsForSender(senderId: number): void {
  for (const [rootKey, token] of watcherLifecycleState.inFlightLocalInstalls) {
    token.listeners.delete(senderId)
    if (token.listeners.size === 0) {
      token.cancelled = true
      token.abortController.abort()
      watcherLifecycleState.localSubscribeTimeoutAttempts.delete(rootKey)
    }
  }
  for (const [rootKey, retry] of watcherLifecycleState.pendingLocalCapacityRetries) {
    retry.listeners.delete(senderId)
    if (retry.listeners.size === 0) {
      clearLocalCapacityRetry(rootKey)
    }
  }
}

export function takeLocalCapacityRetryListeners(rootKey: string): WebContents[] {
  const retry = watcherLifecycleState.pendingLocalCapacityRetries.get(rootKey)
  if (!retry) {
    return []
  }
  retry.cancelWait()
  watcherLifecycleState.pendingLocalCapacityRetries.delete(rootKey)
  return [...retry.listeners.values()].filter((listener) => !listener.isDestroyed())
}

export function clearLocalCapacityRetry(rootKey: string): void {
  const retry = watcherLifecycleState.pendingLocalCapacityRetries.get(rootKey)
  retry?.cancelWait()
  watcherLifecycleState.pendingLocalCapacityRetries.delete(rootKey)
  watcherLifecycleState.localSubscribeTimeoutAttempts.delete(rootKey)
  if (isDocumentWatcherKey(rootKey)) {
    forgetLocalWatchPauseState(rootKey)
  }
}

export function addLocalWatchListener(rootKey: string, sender: WebContents): void {
  const root = watcherLifecycleState.watchedRoots.get(rootKey)
  if (!root || sender.isDestroyed()) {
    return
  }
  root.listeners.set(sender.id, sender)
  registerWatcherSenderCleanup(sender)
}

export function addCancelledInstallWaiter(
  waitersByKey: CancelledInstallWaiters,
  key: string,
  sender: WebContents,
  documentPath?: string
): symbol {
  const token = Symbol('cancelled-install-wait')
  const waiters = waitersByKey.get(key) ?? new Map<number, CancelledInstallWaiter>()
  waiters.set(sender.id, { token, sender, ...(documentPath ? { documentPath } : {}) })
  waitersByKey.set(key, waiters)
  return token
}

/** Remove only a waiter still owned by this token. */
export function takeCancelledInstallWaiter(
  waitersByKey: CancelledInstallWaiters,
  key: string,
  senderId: number,
  token: symbol
): boolean {
  if (waitersByKey.get(key)?.get(senderId)?.token !== token) {
    return false
  }
  forgetCancelledInstallWaiter(waitersByKey, key, senderId)
  return true
}

export function forgetCancelledInstallWaiter(
  waitersByKey: CancelledInstallWaiters,
  key: string,
  senderId: number
): void {
  const waiters = waitersByKey.get(key)
  waiters?.delete(senderId)
  if (waiters?.size === 0) {
    waitersByKey.delete(key)
  }
}

export function registerWatcherSenderCleanup(sender: WebContents): AbortSignal {
  return captureWatcherSenderLifetime(sender, () => {
    cleanupLocalWatchersForSender(sender.id)
  })
}

function cleanupLocalWatchersForSender(senderId: number): void {
  for (const [key, tokens] of watcherLifecycleState.pendingLocalDocumentAuths) {
    tokens.delete(senderId)
    if (tokens.size === 0) {
      watcherLifecycleState.pendingLocalDocumentAuths.delete(key)
    }
  }
  for (const key of Array.from(watcherLifecycleState.cancelledLocalInstallWaiters.keys())) {
    forgetCancelledInstallWaiter(watcherLifecycleState.cancelledLocalInstallWaiters, key, senderId)
  }
  for (const [rootKey, suspended] of watcherLifecycleState.suspendedLocalWatcherListeners) {
    suspended.listeners.delete(senderId)
    if (suspended.listeners.size === 0) {
      watcherLifecycleState.suspendedLocalWatcherListeners.delete(rootKey)
    }
  }
  cleanupInFlightLocalInstallsForSender(senderId)
  for (const [key, watchedRoot] of watcherLifecycleState.watchedRoots) {
    if (!watchedRoot.listeners.has(senderId)) {
      continue
    }
    watchedRoot.listeners.delete(senderId)
    if (watchedRoot.listeners.size === 0) {
      const pending = watcherLifecycleState.pendingTeardowns.get(key)
      if (pending) {
        clearTimeout(pending)
        watcherLifecycleState.pendingTeardowns.delete(key)
      }
      cancelLocalBatchFlush(watchedRoot)
      trackDetachedLocalUnsubscribe(key, watchedRoot)
      watcherLifecycleState.watchedRoots.delete(key)
      if (isDocumentWatcherKey(key)) {
        forgetLocalWatchPauseState(key)
      }
    }
  }
}
