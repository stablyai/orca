import type { ChildProcess } from 'node:child_process'
import {
  failAllWatcherSubscriptions,
  resolvePendingWatcherUnsubscribes
} from './parcel-watcher-host-subscriptions'
import {
  createWatcherChildTerminationFailure,
  terminateWatcherChild
} from '../child-lifecycle/parcel-watcher-child-termination'
import { resetPendingSubscribeAttempt } from './parcel-watcher-pending-subscribe'
import { WatcherProcessFailure } from '../../../../filesystem/watcher-process/parcel-watcher-process-failure'
import type { WatcherProcessSubscriptionRecord } from '../../../../filesystem/watcher-process/parcel-watcher-process-subscription'
import type { WatcherRecoveryBindings } from './parcel-watcher-child-recovery'

export function restoreWatcherRecordsAfterCancellation(
  records: Map<number, WatcherProcessSubscriptionRecord>,
  ensureWatcherProcess: () => ChildProcess | null,
  sendSubscribe: (child: ChildProcess, record: WatcherProcessSubscriptionRecord) => void,
  onUnavailable: () => void
): void {
  if (records.size === 0) {
    return
  }
  const replacement = ensureWatcherProcess()
  if (!replacement) {
    failAllWatcherSubscriptions(
      records,
      new WatcherProcessFailure(
        'file watcher process unavailable after subscription cancellation',
        'supervisor',
        'process_unavailable'
      )
    )
    onUnavailable()
    return
  }
  for (const record of records.values()) {
    record.interrupted = true
    resetPendingSubscribeAttempt(record)
    sendSubscribe(replacement, record)
  }
}

export function failWatcherRecordsAfterTerminationDeadline(
  records: Map<number, WatcherProcessSubscriptionRecord>,
  error = new WatcherProcessFailure(
    'file watcher process did not exit after termination deadline',
    'supervisor',
    'process_unavailable'
  )
): void {
  failAllWatcherSubscriptions(records, error)
}

export async function restartCancelledWatcherChild(
  child: ChildProcess,
  bindings: WatcherRecoveryBindings,
  onTerminationFinished: (exited: boolean) => boolean
): Promise<void> {
  const {
    records,
    pendingUnsubscribes,
    cancelledSubscribes,
    ensureWatcherProcess,
    sendSubscribe,
    removeCanary
  } = bindings
  const exited = await terminateWatcherChild(child)
  const shouldRestore = onTerminationFinished(exited)
  if (!exited) {
    const error = createWatcherChildTerminationFailure(child)
    cancelledSubscribes.finishRestart(child, error)
    resolvePendingWatcherUnsubscribes(pendingUnsubscribes, error)
    failWatcherRecordsAfterTerminationDeadline(records, error)
    throw error
  }
  cancelledSubscribes.finishRestart(child)
  resolvePendingWatcherUnsubscribes(pendingUnsubscribes)
  if (!shouldRestore) {
    return
  }
  restoreWatcherRecordsAfterCancellation(records, ensureWatcherProcess, sendSubscribe, removeCanary)
}
