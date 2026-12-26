import type { WebContents } from 'electron'
import { onWatcherChildCapacityAvailable } from '../../../filesystem/watcher-process/child-lifecycle/parcel-watcher-child-registry'

import {
  type LocalWatcherCapacityRetry,
  watcherLifecycleState
} from '../../../filesystem/local-watchers/filesystem-watcher-lifecycle-state'
import {
  clearLocalCapacityRetry,
  registerWatcherSenderCleanup
} from './filesystem-watcher-listener-lifecycle'
import { isWatcherRemovalInProgressError } from '../../../workspaces/removal/watcher-removal-gate'
import type { FsChangedPayload } from '../../../../shared/file-watch/filesystem-change-event'
import { CRASH_FUSE_COOLDOWN_INITIAL_MS } from '../../../filesystem/watcher-process/parcel-watcher-crash-fuse'
import { publishLocalWatchPause, sendLocalWatchPauseTo } from './filesystem-watcher-pause-state'
import { getLocalWatcherRoot } from '../../../filesystem/local-watchers/filesystem-watcher-paths'
import { startCrashFuseResync } from './filesystem-watcher-crash-fuse-resync'

export type SubscribeLocalWatcher = (worktreePath: string, sender: WebContents) => Promise<void>
/** Calls `retry` when installing may succeed again, and may call `resync` while waiting; returns a cancel. */
export type WaitForLocalWatcherRetry = (
  retry: () => Promise<void>,
  resync: { rootKey: string; run: (reason?: Pick<FsChangedPayload, 'linkTooLarge'>) => void }
) => () => void

// Nothing watches the root meanwhile, so overflow resyncs stand in for its events.
export function waitForLocalWatcherCooldown(cooldownMs: number): WaitForLocalWatcherRetry {
  return (retry, resync) => {
    const stopResync = startCrashFuseResync(resync.rootKey, resync.run)
    const timer = setTimeout(() => {
      stopResync()
      void retry()
    }, cooldownMs)
    timer.unref?.()
    return () => {
      clearTimeout(timer)
      stopResync()
    }
  }
}

// Why the base cooldown: the fuse settles lazily on the next subscribe, so an escalated fuse costs one failed attempt per interval.
export const waitForWatcherCrashFuseCooldown = waitForLocalWatcherCooldown(
  CRASH_FUSE_COOLDOWN_INITIAL_MS
)

export function scheduleLocalCapacityRetry(
  rootKey: string,
  worktreePath: string,
  listeners: Map<number, WebContents>,
  subscribe: SubscribeLocalWatcher,
  waitForRetry: WaitForLocalWatcherRetry = onWatcherChildCapacityAvailable
): void {
  const rootPath = getLocalWatcherRoot(worktreePath).path
  const existing = watcherLifecycleState.pendingLocalCapacityRetries.get(rootKey)
  if (existing) {
    for (const listener of listeners.values()) {
      if (!listener.isDestroyed()) {
        existing.listeners.set(listener.id, listener)
        // Merging changes no pause input, so a publish would not reach the new listener.
        sendLocalWatchPauseTo(rootKey, rootPath, listener)
      }
    }
    return
  }

  let retry!: LocalWatcherCapacityRetry
  const resync = (reason?: Pick<FsChangedPayload, 'linkTooLarge'>): void => {
    const payload: FsChangedPayload = {
      worktreePath: rootPath,
      events: [{ kind: 'overflow', absolutePath: rootPath }],
      resync: true,
      watchStillDown: true,
      ...reason
    }
    for (const listener of retry.listeners.values()) {
      if (!listener.isDestroyed()) {
        listener.send('fs:changed', payload)
      }
    }
  }
  const cancelWait = waitForRetry(
    async () => {
      if (watcherLifecycleState.pendingLocalCapacityRetries.get(rootKey) !== retry) {
        return
      }
      watcherLifecycleState.pendingLocalCapacityRetries.delete(rootKey)
      await Promise.all(
        [...retry.listeners.values()].map(async (listener) => {
          if (listener.isDestroyed()) {
            return
          }
          await subscribe(worktreePath, listener).catch((error: unknown) => {
            if (!isWatcherRemovalInProgressError(error)) {
              console.error(`[filesystem-watcher] capacity retry failed for ${rootKey}:`, error)
            }
          })
          // Writes after IPC returned but before installation require a resync.
          const root = watcherLifecycleState.watchedRoots.get(rootKey)
          if (root?.listeners.has(listener.id) && !listener.isDestroyed()) {
            listener.send('fs:changed', {
              worktreePath: root.rootPath,
              events: [{ kind: 'overflow', absolutePath: root.rootPath }],
              resync: true
            } satisfies FsChangedPayload)
          }
        })
      )
    },
    { rootKey, run: resync }
  )
  retry = { listeners: new Map(), cancelWait }
  watcherLifecycleState.pendingLocalCapacityRetries.set(rootKey, retry)
  for (const listener of listeners.values()) {
    if (!listener.isDestroyed()) {
      retry.listeners.set(listener.id, listener)
      registerWatcherSenderCleanup(listener)
    }
  }
  if (retry.listeners.size === 0) {
    clearLocalCapacityRetry(rootKey)
    return
  }
  // A root whose watch dropped after install (crash fuse) has no subscribe in flight to announce it.
  publishLocalWatchPause(rootKey, rootPath)
}
