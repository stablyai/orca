import type { ChildProcess } from 'node:child_process'
import { removeWatcherCanaryDirectory } from '../child-lifecycle/parcel-watcher-canary-directory'
import { resolvePendingWatcherUnsubscribes } from './parcel-watcher-host-subscriptions'
import {
  resetPendingSubscribeAttempt,
  takePendingSubscribe
} from './parcel-watcher-pending-subscribe'
import {
  requireWatcherChildTermination,
  signalWatcherChild
} from '../child-lifecycle/parcel-watcher-child-termination'
import { watcherHostFailure } from '../../../../filesystem/watcher-process/parcel-watcher-process-failure'
import type { WatcherRecoveryBindings } from './parcel-watcher-child-recovery'

export type DisposeWatcherSupervisorResult = {
  canaryDir: null
  barrier: Promise<void> | null
}

export function disposeWatcherSupervisor(
  child: ChildProcess | null,
  terminating: ChildProcess | null,
  existingBarrier: Promise<void> | null,
  bindings: Pick<
    WatcherRecoveryBindings,
    'records' | 'pendingUnsubscribes' | 'cancelledSubscribes'
  >,
  canaryDir: string | null
): DisposeWatcherSupervisorResult {
  const { records, pendingUnsubscribes, cancelledSubscribes } = bindings
  const error = watcherHostFailure('file watcher supervisor disposed', 'supervisor_disposed')
  for (const record of records.values()) {
    resetPendingSubscribeAttempt(record)
    takePendingSubscribe(record)?.reject(error)
  }
  records.clear()
  const cleanupCanary = (): null => removeWatcherCanaryDirectory(canaryDir)
  const liveChildren = [child, terminating].filter(
    (proc, index, list): proc is ChildProcess =>
      proc !== null &&
      proc.exitCode === null &&
      proc.signalCode === null &&
      list.indexOf(proc) === index
  )
  if (liveChildren.length > 0 || existingBarrier) {
    const drainedUnsubscribes = new Map(pendingUnsubscribes)
    pendingUnsubscribes.clear()
    // Wait until every active or already-terminating child exits before resolving teardown callers.
    const waits: Promise<void>[] = liveChildren.map((proc) =>
      requireWatcherChildTermination(proc).then(
        () => {
          cancelledSubscribes.completeForChild(proc)
        },
        (terminationError: unknown) => {
          const failure =
            terminationError instanceof Error
              ? terminationError
              : new Error(String(terminationError))
          cancelledSubscribes.completeForChild(proc, failure)
          throw failure
        }
      )
    )
    if (existingBarrier) {
      waits.push(existingBarrier)
    }
    const barrier = Promise.allSettled(waits).then((results) => {
      const firstRejected = results.find(
        (result): result is PromiseRejectedResult => result.status === 'rejected'
      )
      const failure = firstRejected
        ? firstRejected.reason instanceof Error
          ? firstRejected.reason
          : new Error(String(firstRejected.reason))
        : undefined
      resolvePendingWatcherUnsubscribes(drainedUnsubscribes, failure)
      if (liveChildren.length === 0) {
        cancelledSubscribes.completeAll(failure)
      }
      cleanupCanary()
      if (failure) {
        throw failure
      }
    })
    void barrier.catch(() => undefined)
    return { canaryDir: null, barrier }
  }
  resolvePendingWatcherUnsubscribes(pendingUnsubscribes)
  cancelledSubscribes.completeAll()
  if (child) {
    signalWatcherChild(child)
  }
  return { canaryDir: cleanupCanary(), barrier: null }
}
