// Ordered, coalescing write-behind admission and timer scheduling for layout-only commands.

import { noteRequestWrite } from '../../request-write-scope'
import { ProfileStateWriterError } from '../../profile-state/writer/profile-state-writer-errors'
import type { DurableProfileStateMutation } from '../store-runtime-state'
import type { AsyncProfileStateAuthority } from './profile-state-authority'
import {
  LAYOUT_WRITE_BEHIND_DEBOUNCE_MS,
  LAYOUT_WRITE_BEHIND_MAX_WAIT_MS,
  LAYOUT_WRITE_BEHIND_RETRY_MAX_MS,
  LAYOUT_WRITE_BEHIND_RETRY_MS
} from '../../terminal-topology/layout-command-write-behind'
import type { PrimaryStateWriteOperationsContext } from './primary-state-write-context'
import type { QueuedDurableMutationBatch, QueuedDurableMutationEntry } from './profile-write-queue'
import { stopAfterFailedPrimaryStateMutation } from './primary-state-write-runtime'
import { canJoinDurableMutationBatch, executeDurableMutationBatch } from './durable-mutation-batch'
import type { DurableMutationBatchRunner } from './durable-mutation-single'

export function enqueueBatchableDurableMutation<T>(args: {
  context: PrimaryStateWriteOperationsContext
  mutate: () => DurableProfileStateMutation<T>
  keepOnWriteFailure: boolean
  runner: DurableMutationBatchRunner
}): Promise<T> {
  const { context, mutate, keepOnWriteFailure, runner } = args
  const { queue } = context
  const { snapshotFileWork } = context.runtime.pendingWork
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const write = new Promise<T>((accept, refuse) => {
    resolve = accept
    reject = refuse
  })
  const entry: QueuedDurableMutationEntry = {
    admit: (run) => {
      const mutation = run(mutate)
      return {
        persist: mutation.persist,
        rollback: mutation.rollback,
        resolve: () => resolve(mutation.value)
      }
    },
    reject
  }
  const { openBatch } = queue
  if (canJoinDurableMutationBatch(openBatch, keepOnWriteFailure)) {
    openBatch.entries.push(entry)
    if (snapshotFileWork) {
      openBatch.pendingSnapshotFileWork = snapshotFileWork
    }
  } else {
    const batch: QueuedDurableMutationBatch = {
      entries: [entry],
      keepOnWriteFailure,
      pendingSnapshotFileWork: snapshotFileWork
    }
    const written = queue.enqueue(
      () => executeDurableMutationBatch(context, batch, runner),
      queue.admissions
    )
    queue.trackAdmission(written)
    queue.offerBatch(batch)
  }
  noteRequestWrite(write)
  return write
}

/** Arm or shorten the coalescing write-behind timer (150ms debounce, 1s max wait; or capped retry backoff). */
export function scheduleWriteBehindTimer(
  context: PrimaryStateWriteOperationsContext,
  onFire: () => void,
  retry = false
): void {
  const { queue } = context
  const { admission, saveTimer } = context.runtime
  if (admission.isClosed || (retry && saveTimer.isArmed)) {
    return
  }
  if (retry) {
    const delayMs = queue.nextRetryDelayMs({
      minMs: LAYOUT_WRITE_BEHIND_RETRY_MS,
      maxMs: LAYOUT_WRITE_BEHIND_RETRY_MAX_MS
    })
    saveTimer.retryAfter('layout', delayMs, onFire)
    return
  }
  saveTimer.debounce(
    'layout',
    { quietMs: LAYOUT_WRITE_BEHIND_DEBOUNCE_MS, maxWaitMs: LAYOUT_WRITE_BEHIND_MAX_WAIT_MS },
    onFire
  )
}

/** True when a failed write-behind flush still has unsaved edits on a recoverable writer. */
export function shouldRetryFailedWriteBehind(
  context: PrimaryStateWriteOperationsContext,
  error: unknown
): boolean {
  const { runtime } = context
  if (
    runtime.admission.isClosed ||
    runtime.admission.fatalError !== null ||
    runtime.changes.isDurable
  ) {
    return false
  }
  if (
    error instanceof ProfileStateWriterError &&
    (error.code === 'profile-state-writer-closed' || error.code === 'profile-state-writer-aborted')
  ) {
    return false
  }
  return true
}

/** Write-behind does not dispatch a worker command immediately, so a busy writer is healthy. */
export function assertAuthorityWritableForWriteBehind(authority: AsyncProfileStateAuthority): void {
  try {
    authority.assertWritable()
  } catch (error) {
    if (error instanceof ProfileStateWriterError && error.code === 'profile-state-writer-busy') {
      return
    }
    throw error
  }
}

/**
 * Commit a layout-only edit in memory and reply immediately; disk persistence follows on the
 * ordered, coalescing write-behind queue without blocking the reply on worker I/O.
 */
export function executeWriteBehindMutation<T>(args: {
  context: PrimaryStateWriteOperationsContext
  mutate: () => DurableProfileStateMutation<T>
  runAdmittedCallback: (
    callback: () => DurableProfileStateMutation<T>
  ) => DurableProfileStateMutation<T>
  scheduleFlush: () => void
}): Promise<T> {
  const { context, mutate, runAdmittedCallback, scheduleFlush } = args
  const { runtime, queue } = context
  const { admission, changes, pendingWork } = runtime
  // Close any open save-first batch so later save-first writes cannot overtake this edit.
  queue.closeBatches()

  const finalizeMutation = (mutation: DurableProfileStateMutation<T>): T => {
    if (mutation.persist !== false && !(mutation.persist === 'if-dirty' && changes.isDurable)) {
      changes.recordEdit()
      scheduleFlush()
    }
    return mutation.value
  }

  const previousAdmission = queue.admissions
  if (!previousAdmission && !pendingWork.snapshotFileWork) {
    if (admission.fatalError) {
      return Promise.reject(admission.fatalError)
    }
    if (runtime.profileStateAuthority?.asynchronous) {
      try {
        assertAuthorityWritableForWriteBehind(runtime.profileStateAuthority)
      } catch (error) {
        return Promise.reject(error)
      }
    }
    let mutation: DurableProfileStateMutation<T>
    try {
      mutation = runAdmittedCallback(mutate)
    } catch (error) {
      const stopped = stopAfterFailedPrimaryStateMutation(runtime, error).then(() => {
        throw error
      })
      queue.trackAdmission(stopped)
      noteRequestWrite(stopped)
      return stopped
    }
    return Promise.resolve(finalizeMutation(mutation))
  }

  const applyInMemory = async (): Promise<T> => {
    admission.assertAcceptsMutations()
    admission.assertNoFatalError()
    if (runtime.profileStateAuthority?.asynchronous) {
      assertAuthorityWritableForWriteBehind(runtime.profileStateAuthority)
    }
    if (pendingWork.snapshotFileWork) {
      await pendingWork.snapshotFileWork
    }
    admission.assertAcceptsMutations()
    let mutation: DurableProfileStateMutation<T>
    try {
      mutation = runAdmittedCallback(mutate)
    } catch (error) {
      await stopAfterFailedPrimaryStateMutation(runtime, error)
      throw error
    }
    return finalizeMutation(mutation)
  }

  const write = previousAdmission ? previousAdmission.then(applyInMemory) : applyInMemory()
  queue.trackAdmission(write)
  noteRequestWrite(write)
  return write
}
