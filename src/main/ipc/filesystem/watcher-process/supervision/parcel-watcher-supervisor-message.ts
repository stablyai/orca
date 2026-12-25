import type { ChildProcess } from 'node:child_process'
import type { WatcherCancellationTracker } from './parcel-watcher-cancellation-tracker'
import { cancelInterruptedWatcherSubscribe } from './parcel-watcher-interrupted-cancellation'
import {
  handleWatcherHostMessage,
  type PendingWatcherUnsubscribe,
  reportWatcherTerminalError,
  retireHostWatcherSubscription
} from './parcel-watcher-host-subscriptions'
import {
  startInterruptedSubscribeTimeout,
  startPendingSubscribeTimeout
} from './parcel-watcher-pending-subscribe'
import { WatcherProcessFailure } from '../../../../filesystem/watcher-process/parcel-watcher-process-failure'
import type { WatcherToHostMessage } from '../../../../filesystem/watcher-process/parcel-watcher-process-protocol'
import type { WatcherProcessSubscriptionRecord } from '../../../../filesystem/watcher-process/parcel-watcher-process-subscription'

type WatcherSupervisorMessageContext = {
  records: Map<number, WatcherProcessSubscriptionRecord>
  pendingUnsubscribes: Map<number, PendingWatcherUnsubscribe>
  cancelledSubscribes: WatcherCancellationTracker
  child: ChildProcess | null
  cancelPendingSubscribe: (
    record: WatcherProcessSubscriptionRecord,
    error: WatcherProcessFailure
  ) => void
  restartAfterCancelledSubscribe: (child: ChildProcess | null) => Promise<void>
  terminateUnavailableChild: (child: ChildProcess | null) => void
  shouldReportTerminalError: () => boolean
  killWatcherChildIfIdle: () => void
}

function cancelInterrupted(
  context: WatcherSupervisorMessageContext,
  record: WatcherProcessSubscriptionRecord,
  error: WatcherProcessFailure
): void {
  cancelInterruptedWatcherSubscribe({
    record,
    error,
    records: context.records,
    reportTerminalError: reportWatcherTerminalError,
    restartChild: () => context.restartAfterCancelledSubscribe(context.child)
  })
}

export function handleWatcherSupervisorMessage(
  message: Exclude<WatcherToHostMessage, { op: 'delivery-health' }>,
  context: WatcherSupervisorMessageContext
): void {
  const record = context.records.get(message.id)
  if (message.op === 'subscribe-started') {
    if (record) {
      startPendingSubscribeTimeout(record, (error) => context.cancelPendingSubscribe(record, error))
      startInterruptedSubscribeTimeout(record, (error) => cancelInterrupted(context, record, error))
    }
    return
  }
  if (message.op === 'watch-error' && record) {
    const error = new WatcherProcessFailure(message.message, 'subscription', 'subscribe_failed')
    if (record.pendingSubscribe) {
      // Setup failed before readiness; cancel the crawl so a late ack cannot expose a dead root.
      context.cancelPendingSubscribe(record, error)
      return
    }
    if (record.interrupted && record.crawlStarted) {
      // Recovery has no pending caller, but its unready replacement must also reject late acks.
      cancelInterrupted(context, record, error)
      return
    }
  }
  if (message.op === 'watch-error') {
    if (record) {
      void retireHostWatcherSubscription(
        record,
        new Error(message.message),
        context.shouldReportTerminalError
      )
    }
    return
  }
  if (message.op === 'cancel-requires-restart') {
    if (context.cancelledSubscribes.has(message.id)) {
      context.restartAfterCancelledSubscribe(context.child)
    }
    return
  }
  if (message.op === 'unsubscribe-failed') {
    context.terminateUnavailableChild(context.child)
    return
  }
  if (message.op === 'unsubscribed') {
    const completedCancellation = context.cancelledSubscribes.complete(message.id)
    handleWatcherHostMessage(
      message,
      context.records,
      context.pendingUnsubscribes,
      reportWatcherTerminalError,
      context.killWatcherChildIfIdle
    )
    if (completedCancellation) {
      context.killWatcherChildIfIdle()
    }
    return
  }
  handleWatcherHostMessage(
    message,
    context.records,
    context.pendingUnsubscribes,
    reportWatcherTerminalError,
    context.killWatcherChildIfIdle
  )
}
