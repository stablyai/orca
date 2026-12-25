import { isWatcherChildConnected } from '../child-lifecycle/parcel-watcher-child-messaging'
import type { ChildProcess } from 'node:child_process'
import {
  resetPendingSubscribeAttempt,
  takePendingSubscribe
} from './parcel-watcher-pending-subscribe'
import {
  isWatcherProcessFailure,
  WatcherProcessFailure
} from '../../../../filesystem/watcher-process/parcel-watcher-process-failure'
import type {
  HostToWatcherMessage,
  WatcherToHostMessage
} from '../../../../filesystem/watcher-process/parcel-watcher-process-protocol'
import type {
  WatcherProcessSubscription,
  WatcherProcessSubscriptionRecord
} from '../../../../filesystem/watcher-process/parcel-watcher-process-subscription'
import { RUNTIME_FILE_WATCH_CANCEL_TIMEOUT_MS as WATCHER_PROCESS_UNSUBSCRIBE_TIMEOUT_MS } from '../../../../../shared/file-watch/runtime-file-watch-limits'

export type PendingWatcherUnsubscribe = (error?: Error) => void

const terminalTeardownFailures = new WeakMap<WatcherProcessSubscriptionRecord, Error>()
const pendingRecordUnsubscribes = new WeakMap<WatcherProcessSubscriptionRecord, Promise<void>>()
const hostSubscriptions = new WeakMap<
  WatcherProcessSubscriptionRecord,
  WatcherProcessSubscription
>()

export function handleWatcherHostMessage(
  message: Exclude<
    WatcherToHostMessage,
    { op: 'subscribe-started' } | { op: 'cancel-requires-restart' } | { op: 'delivery-health' }
  >,
  records: Map<number, WatcherProcessSubscriptionRecord>,
  pendingUnsubscribes: Map<number, PendingWatcherUnsubscribe>,
  reportTerminalError: (record: WatcherProcessSubscriptionRecord, error: Error) => void,
  killWatcherChildIfIdle: () => void
): void {
  if (message.op === 'unsubscribed') {
    const settle = pendingUnsubscribes.get(message.id)
    pendingUnsubscribes.delete(message.id)
    settle?.()
    return
  }
  const record = records.get(message.id)
  if (!record) {
    return
  }
  if (message.op === 'subscribed') {
    resetPendingSubscribeAttempt(record)
    takePendingSubscribe(record)?.resolve()
    if (record.interrupted) {
      record.interrupted = false
      record.hooks.onInterruption?.()
    }
    return
  }
  if (message.op === 'subscribe-failed') {
    records.delete(message.id)
    resetPendingSubscribeAttempt(record)
    const pending = takePendingSubscribe(record)
    const error = new WatcherProcessFailure(message.message, 'subscription', 'subscribe_failed')
    if (pending) {
      pending.reject(error)
    } else {
      reportTerminalError(record, error)
    }
    killWatcherChildIfIdle()
    return
  }
  if (message.op === 'events') {
    record.callback(null, message.events)
    return
  }
  if (message.op === 'overflow') {
    record.hooks.onOverflow?.()
    return
  }
  record.callback(new Error(message.message), [])
}

export function reportWatcherTerminalError(
  record: WatcherProcessSubscriptionRecord,
  error: Error
): void {
  if (isWatcherProcessFailure(error) && error.physicalExit) {
    terminalTeardownFailures.set(record, error)
    const clearFailure = (): void => {
      if (terminalTeardownFailures.get(record) === error) {
        terminalTeardownFailures.delete(record)
      }
    }
    void error.physicalExit.then(clearFailure, clearFailure)
  }
  if (record.hooks.onTerminalError) {
    record.hooks.onTerminalError(error)
    return
  }
  record.callback(error, [])
}

export function failAllWatcherSubscriptions(
  records: Map<number, WatcherProcessSubscriptionRecord>,
  error: Error
): void {
  // Snapshot first: onTerminalError hooks can dispose the supervisor and clear `records`.
  for (const record of Array.from(records.values())) {
    resetPendingSubscribeAttempt(record)
    const pending = takePendingSubscribe(record)
    if (pending) {
      pending.reject(error)
    } else {
      reportWatcherTerminalError(record, error)
    }
  }
  records.clear()
}

export function resolvePendingWatcherUnsubscribes(
  pendingUnsubscribes: Map<number, PendingWatcherUnsubscribe>,
  error?: Error
): void {
  for (const settle of pendingUnsubscribes.values()) {
    settle(error)
  }
  pendingUnsubscribes.clear()
}

export type CreateHostWatcherSubscriptionOptions = {
  record: WatcherProcessSubscriptionRecord
  records: Map<number, WatcherProcessSubscriptionRecord>
  pendingUnsubscribes: Map<number, PendingWatcherUnsubscribe>
  getChild: () => ChildProcess | null
  getTerminationPromise: () => Promise<void> | null
  killWatcherChildIfIdle: () => Promise<void>
  terminateUnavailableChild: (child: ChildProcess | null) => Promise<void>
  sendToChild: (child: ChildProcess, message: HostToWatcherMessage) => void
}

export function createHostWatcherSubscription({
  record,
  records,
  pendingUnsubscribes,
  getChild,
  getTerminationPromise,
  killWatcherChildIfIdle,
  terminateUnavailableChild,
  sendToChild
}: CreateHostWatcherSubscriptionOptions): WatcherProcessSubscription {
  const existing = hostSubscriptions.get(record)
  if (existing) {
    return existing
  }
  const unsubscribe = (): Promise<void> => {
    const terminalFailure = terminalTeardownFailures.get(record)
    if (terminalFailure) {
      return Promise.reject(terminalFailure)
    }
    const termination = getTerminationPromise()
    if (!records.delete(record.id)) {
      return termination ?? Promise.resolve()
    }
    resetPendingSubscribeAttempt(record)
    if (termination) {
      return termination
    }
    if (records.size === 0) {
      return killWatcherChildIfIdle()
    }
    const child = getChild()
    const childExited = child !== null && (child.exitCode !== null || child.signalCode !== null)
    if (!isWatcherChildConnected(child)) {
      if (childExited) {
        // Child already exited and is draining final buffered stdout frames; let EOF drive recovery.
        return Promise.resolve()
      }
      return terminateUnavailableChild(child)
    }
    return new Promise((resolve, reject) => {
      const onTimeout = (): void => {
        if (pendingUnsubscribes.get(record.id) !== settle) {
          return
        }
        // Canary setup may fail; an independent host deadline must still release native handles.
        void terminateUnavailableChild(child).catch(() => undefined)
      }
      const timer = setTimeout(onTimeout, WATCHER_PROCESS_UNSUBSCRIBE_TIMEOUT_MS)
      timer.unref?.()
      const settle: PendingWatcherUnsubscribe = (error) => {
        clearTimeout(timer)
        if (error) {
          reject(error)
        } else {
          resolve()
        }
      }
      pendingUnsubscribes.set(record.id, settle)
      sendToChild(child, { op: 'unsubscribe', id: record.id })
    })
  }
  const subscription: WatcherProcessSubscription = {
    unsubscribe: (): Promise<void> => {
      const pending = pendingRecordUnsubscribes.get(record)
      if (pending) {
        return pending
      }
      const closing = unsubscribe()
      pendingRecordUnsubscribes.set(record, closing)
      const clearPending = (): void => {
        if (pendingRecordUnsubscribes.get(record) === closing) {
          pendingRecordUnsubscribes.delete(record)
        }
      }
      void closing.then(clearPending, clearPending)
      return closing
    }
  }
  hostSubscriptions.set(record, subscription)
  return subscription
}

export async function retireHostWatcherSubscription(
  record: WatcherProcessSubscriptionRecord,
  error: Error,
  shouldReport: () => boolean
): Promise<void> {
  try {
    await hostSubscriptions.get(record)?.unsubscribe()
  } catch (teardownError) {
    error = teardownError instanceof Error ? teardownError : new Error(String(teardownError))
  }
  if (shouldReport()) {
    reportWatcherTerminalError(record, error)
  }
}
