import type { ChildProcess } from 'node:child_process'
import {
  failAllWatcherSubscriptions,
  type PendingWatcherUnsubscribe,
  resolvePendingWatcherUnsubscribes
} from './parcel-watcher-host-subscriptions'
import type { WatcherCancellationTracker } from './parcel-watcher-cancellation-tracker'
import {
  createWatcherChildTerminationFailure,
  terminateWatcherChild
} from '../child-lifecycle/parcel-watcher-child-termination'
import { resetPendingSubscribeAttempt } from './parcel-watcher-pending-subscribe'
import type { WatcherProcessCrashFuse } from '../../../../filesystem/watcher-process/parcel-watcher-crash-fuse'
import { WatcherProcessFailure } from '../../../../filesystem/watcher-process/parcel-watcher-process-failure'
import type { WatcherProcessSubscriptionRecord } from '../../../../filesystem/watcher-process/parcel-watcher-process-subscription'

export type WatcherRecoveryBindings = {
  records: Map<number, WatcherProcessSubscriptionRecord>
  pendingUnsubscribes: Map<number, PendingWatcherUnsubscribe>
  cancelledSubscribes: WatcherCancellationTracker
  crashFuse: WatcherProcessCrashFuse
  ensureWatcherProcess: () => ChildProcess | null
  sendSubscribe: (child: ChildProcess, record: WatcherProcessSubscriptionRecord) => void
  removeCanary: () => void
}

/** Replay live records when a dead-but-draining child is replaced before its onGone runs. */
export function replayRecordsOntoReplacementChild(
  replacedChild: ChildProcess,
  replacement: ChildProcess,
  existingRecords: readonly WatcherProcessSubscriptionRecord[],
  bindings: Pick<
    WatcherRecoveryBindings,
    'records' | 'pendingUnsubscribes' | 'cancelledSubscribes' | 'sendSubscribe'
  >
): void {
  bindings.cancelledSubscribes.completeForChild(replacedChild)
  resolvePendingWatcherUnsubscribes(bindings.pendingUnsubscribes)
  for (const record of existingRecords) {
    if (bindings.records.get(record.id) === record) {
      record.interrupted = true
      bindings.sendSubscribe(replacement, record)
    }
  }
}

export function recoverWatcherRecordsAfterChildGone(
  bindings: Pick<
    WatcherRecoveryBindings,
    'records' | 'crashFuse' | 'ensureWatcherProcess' | 'sendSubscribe' | 'removeCanary'
  >,
  shutdownRequested: boolean,
  code?: number | null,
  signal?: NodeJS.Signals | null
): void {
  const { records, crashFuse, ensureWatcherProcess, sendSubscribe, removeCanary } = bindings
  if (code !== undefined && (code !== 0 || signal)) {
    console.error(
      `[parcel-watcher-process] watcher process exited (code=${code}, signal=${signal})`
    )
  }
  if (shutdownRequested || records.size === 0) {
    return
  }
  crashFuse.recordCrash()
  for (const record of records.values()) {
    record.interrupted = true
    resetPendingSubscribeAttempt(record)
  }
  const replacement = ensureWatcherProcess()
  if (!replacement) {
    console.error(
      '[parcel-watcher-process] watcher process crashed repeatedly; native file watching paused until the crash fuse cooldown elapses'
    )
    failAllWatcherSubscriptions(
      records,
      new WatcherProcessFailure(
        'file watcher process crashed repeatedly',
        'supervisor',
        'supervisor_crash_fuse'
      )
    )
    removeCanary()
    return
  }
  console.error(
    `[parcel-watcher-process] watcher process crashed; resubscribing ${records.size} root(s)`
  )
  for (const record of records.values()) {
    sendSubscribe(replacement, record)
  }
}

export async function terminateDisconnectedWatcherChild(
  child: ChildProcess,
  bindings: WatcherRecoveryBindings,
  onTerminationFinished: (exited: boolean) => boolean
): Promise<void> {
  const exited = await terminateWatcherChild(child)
  const error = exited ? undefined : createWatcherChildTerminationFailure(child)
  bindings.cancelledSubscribes.completeForChild(child, error)
  const shouldRestore = onTerminationFinished(exited)
  resolvePendingWatcherUnsubscribes(bindings.pendingUnsubscribes, error)
  if (error) {
    failAllWatcherSubscriptions(bindings.records, error)
    throw error
  }
  if (shouldRestore) {
    recoverWatcherRecordsAfterChildGone(bindings, false)
  }
}
