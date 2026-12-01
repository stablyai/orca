import type { ChildProcess } from 'node:child_process'
import { access } from 'node:fs/promises'
import { sendToWatcherChild } from '../child-lifecycle/parcel-watcher-child-messaging'
import {
  createHostWatcherSubscription,
  type PendingWatcherUnsubscribe
} from './parcel-watcher-host-subscriptions'

import { subscribeWithInProcessWatcher } from '../native-subscriptions/parcel-watcher-in-process-fallback'
import {
  installPendingSubscribeControls,
  resetPendingSubscribeAttempt
} from './parcel-watcher-pending-subscribe'
import { WatcherProcessFailure } from '../parcel-watcher-process-failure'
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
  isShutdownRequested: () => boolean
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

export async function subscribeThroughWatcherSupervisor({
  dir,
  callback: rawCallback,
  opts,
  hooks,
  isShutdownRequested,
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
  if (isShutdownRequested()) {
    throw new WatcherProcessFailure(
      'file watcher supervisor disposed',
      'supervisor',
      'supervisor_disposed'
    )
  }
  if (hooks.signal?.aborted) {
    throw new WatcherProcessFailure(
      'file watcher subscription aborted',
      'subscription',
      'subscribe_aborted'
    )
  }
  // Watch the resolved directory, then restore caller spelling for desktop/runtime/relay paths; native backends reject or canonicalize aliases.
  const { watchRoot, rewriteEventPath } = resolveWatcherRootPaths(dir)
  const callback: WatcherProcessCallback = (error, events) =>
    rawCallback(error, rewriteWatcherEvents(events, rewriteEventPath))
  // Vitest mocks Parcel in-process instead of forking a watcher child.
  if (process.env.VITEST && useInProcessVitestFallback) {
    return subscribeWithInProcessWatcher(watchRoot, callback, opts, hooks)
  }
  const hasEntry = await access(entryPath).then(
    () => true,
    () => false
  )
  if (isShutdownRequested()) {
    throw new WatcherProcessFailure(
      'file watcher supervisor disposed',
      'supervisor',
      'supervisor_disposed'
    )
  }
  if (hooks.signal?.aborted) {
    throw new WatcherProcessFailure(
      'file watcher subscription aborted',
      'subscription',
      'subscribe_aborted'
    )
  }
  if (!hasEntry) {
    throw new WatcherProcessFailure(
      `watcher process entry is missing: ${entryPath}`,
      'supervisor',
      'entry_missing'
    )
  }
  const record: WatcherProcessSubscriptionRecord = {
    id: allocateId(),
    dir: watchRoot,
    opts,
    callback,
    hooks,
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
    record.pendingSubscribe = {
      resolve: () =>
        resolve(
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
        ),
      reject
    }
    installPendingSubscribeControls(record, (error) => cancelPendingSubscribe(record, error))
    sendSubscribe(child, record)
  })
}
