import type { ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { sendToWatcherChild } from '../child-lifecycle/parcel-watcher-child-messaging'
import {
  createHostWatcherSubscription,
  type PendingWatcherUnsubscribe
} from './parcel-watcher-host-subscriptions'

import { subscribeWithInProcessWatcher } from '../native-subscriptions/parcel-watcher-in-process-fallback'
import {
  installPendingSubscribeControls,
  resetPendingSubscribeAttempt,
  takePendingSubscribe
} from './parcel-watcher-pending-subscribe'
import { WatcherProcessFailure } from '../parcel-watcher-process-failure'
import { isFilesystemDriveRoot } from '../../../../../shared/file-watch/filesystem-drive-root'
import { RUNTIME_FILE_WATCH_CRAWL_TIMEOUT_MS } from '../../../../../shared/file-watch/runtime-file-watch-limits'
import {
  rewriteWatcherEvents,
  resolveWatcherRootPaths
} from '../root-paths/watcher-event-root-path-rewrite'
import type {
  HostToWatcherMessage,
  WatcherProcessSubscribeOptions
} from '../parcel-watcher-process-protocol'
import type {
  WatcherProcessCallback,
  WatcherProcessHooks,
  WatcherProcessSubscription,
  WatcherProcessSubscriptionRecord
} from '../parcel-watcher-process-subscription'

type WatcherSupervisorSubscribeOptions = {
  dir: string
  callback: WatcherProcessCallback
  opts: WatcherProcessSubscribeOptions
  hooks: WatcherProcessHooks
  shutdownRequested: boolean
  entryPath: string
  useInProcessVitestFallback: boolean
  allocateId: () => number
  records: Map<number, WatcherProcessSubscriptionRecord>
  pendingUnsubscribes: Map<number, PendingWatcherUnsubscribe>
  ensureWatcherProcess: (entryPath: string) => ChildProcess | null
  getChild: () => ChildProcess | null
  getTerminationPromise: () => Promise<void> | null
  killWatcherChildIfIdle: () => Promise<void>
  terminateUnavailableChild: (child: ChildProcess | null) => Promise<void>
  sendSubscribe: (child: ChildProcess, record: WatcherProcessSubscriptionRecord) => void
  sendToChild: (child: ChildProcess, message: HostToWatcherMessage) => void
  cancelPendingSubscribe: (
    record: WatcherProcessSubscriptionRecord,
    error: WatcherProcessFailure
  ) => void
}

export function sendWatcherSubscribe(
  child: ChildProcess,
  record: WatcherProcessSubscriptionRecord
): void {
  resetPendingSubscribeAttempt(record)
  sendToWatcherChild(child, {
    op: 'subscribe',
    id: record.id,
    dir: record.dir,
    opts: record.opts,
    delivery: record.hooks.delivery
  })
}

export function subscribeThroughWatcherSupervisor({
  dir,
  callback: rawCallback,
  opts,
  hooks,
  shutdownRequested,
  entryPath,
  useInProcessVitestFallback,
  allocateId,
  records,
  pendingUnsubscribes,
  ensureWatcherProcess,
  getChild,
  getTerminationPromise,
  killWatcherChildIfIdle,
  terminateUnavailableChild,
  sendSubscribe,
  sendToChild,
  cancelPendingSubscribe
}: WatcherSupervisorSubscribeOptions): Promise<WatcherProcessSubscription> {
  if (shutdownRequested) {
    return Promise.reject(
      new WatcherProcessFailure(
        'file watcher supervisor disposed',
        'supervisor',
        'supervisor_disposed'
      )
    )
  }
  if (hooks.signal?.aborted) {
    return Promise.reject(
      new WatcherProcessFailure(
        'file watcher subscription aborted',
        'subscription',
        'subscribe_aborted'
      )
    )
  }
  if (!dir.isWellFormed()) {
    return Promise.reject(
      new WatcherProcessFailure(
        'watch directory path contains unpaired UTF-16 surrogates',
        'subscription',
        'subscribe_failed'
      )
    )
  }
  const maxEventsPerBatch = hooks.delivery?.maxEventsPerBatch
  if (
    maxEventsPerBatch !== undefined &&
    (!Number.isSafeInteger(maxEventsPerBatch) || maxEventsPerBatch < 0)
  ) {
    return Promise.reject(
      new WatcherProcessFailure(
        `invalid maxEventsPerBatch: ${String(maxEventsPerBatch)}`,
        'subscription',
        'subscribe_failed'
      )
    )
  }
  // Individual document watches recheck the open path when an ancestor symlink changes.
  const followDocumentPath =
    opts.mode === 'shallow' &&
    opts.localDocuments &&
    (process.platform === 'darwin' || process.platform === 'linux') &&
    !hooks.acceptResolvedRoot
  const resolved = followDocumentPath ? undefined : resolveWatcherRootPaths(dir)
  const watchRoot = resolved?.watchRoot ?? dir
  if (
    hooks.acceptResolvedRoot &&
    (!resolved || resolved.unresolved || !hooks.acceptResolvedRoot(watchRoot))
  ) {
    return Promise.reject(
      new WatcherProcessFailure(
        'No approved local watcher root',
        'subscription',
        'subscribe_failed'
      )
    )
  }
  if (opts.mode !== 'shallow' && isFilesystemDriveRoot(watchRoot)) {
    return Promise.reject(
      new WatcherProcessFailure(
        `refusing recursive watch on filesystem root: ${watchRoot}`,
        'subscription',
        'subscribe_failed'
      )
    )
  }
  // Bound every recursive crawl so no subscriber can evade the crash fuse via repeated canary restarts.
  const effectiveHooks: WatcherProcessHooks =
    opts.mode !== 'shallow' && hooks.subscribeTimeoutMs === undefined
      ? { ...hooks, subscribeTimeoutMs: RUNTIME_FILE_WATCH_CRAWL_TIMEOUT_MS }
      : hooks
  const callback: WatcherProcessCallback = resolved
    ? (error, events) => rawCallback(error, rewriteWatcherEvents(events, resolved.rewriteEventPath))
    : rawCallback
  // Vitest mocks Parcel in-process instead of forking a watcher child.
  if (process.env.VITEST && useInProcessVitestFallback) {
    return subscribeWithInProcessWatcher(watchRoot, callback, opts, effectiveHooks)
  }
  if (!existsSync(entryPath)) {
    return Promise.reject(
      new WatcherProcessFailure(
        `watcher process entry is missing: ${entryPath}`,
        'supervisor',
        'entry_missing'
      )
    )
  }
  const record: WatcherProcessSubscriptionRecord = {
    id: allocateId(),
    dir: watchRoot,
    opts,
    callback,
    hooks: effectiveHooks,
    interrupted: false,
    crawlStarted: false
  }
  return new Promise<WatcherProcessSubscription>((resolve, reject) => {
    const child = ensureWatcherProcess(entryPath)
    if (!child) {
      reject(
        new WatcherProcessFailure(
          'file watcher process unavailable',
          'supervisor',
          'process_unavailable'
        )
      )
      return
    }
    records.set(record.id, record)
    const release = (): WatcherProcessSubscription =>
      createHostWatcherSubscription({
        record,
        records,
        pendingUnsubscribes,
        getChild,
        getTerminationPromise,
        killWatcherChildIfIdle,
        terminateUnavailableChild,
        sendToChild
      })
    record.pendingSubscribe = { resolve: () => resolve(release()), reject }
    installPendingSubscribeControls(record, (error) => {
      const pending = opts.mode === 'shallow' ? takePendingSubscribe(record) : undefined
      if (!pending) {
        cancelPendingSubscribe(record, error)
        return
      }
      // Cancelling a setup mid-crawl restarts the shared child; unsubscribe waits out a brief shallow setup.
      void release()
        .unsubscribe()
        .then(() => pending.reject(error), pending.reject)
    })
    sendSubscribe(child, record)
  })
}
