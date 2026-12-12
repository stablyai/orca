// Ordered, coalescing write-behind admission and timer scheduling for layout-only commands.

import { noteRequestWrite } from '../../request-write-scope'
import { ProfileStateWriterError } from '../../profile-state/writer/profile-state-writer-errors'
import type { DurableProfileStateMutation } from '../store-runtime-state'
import type { AsyncProfileStateAuthority } from './profile-state-authority'
import { nextRetryDelayMs } from '../../../sqlite/row-cache/row-cache-failure'
import {
  LAYOUT_WRITE_BEHIND_DEBOUNCE_MS,
  LAYOUT_WRITE_BEHIND_MAX_WAIT_MS,
  LAYOUT_WRITE_BEHIND_RETRY_MAX_MS,
  LAYOUT_WRITE_BEHIND_RETRY_MS
} from '../../terminal-topology/layout-command-write-behind'
import type {
  PrimaryStateWriteOperationsContext,
  QueuedDurableMutationBatch,
  QueuedDurableMutationEntry
} from './primary-state-write-context'
import { stopAfterFailedPrimaryStateMutation } from './primary-state-write-runtime'
import { canJoinDurableMutationBatch, executeDurableMutationBatch } from './durable-mutation-batch'
import type { DurableMutationBatchRunner } from './durable-mutation-single'

export function enqueueBatchableDurableMutation<T>(args: {
  context: PrimaryStateWriteOperationsContext
  mutate: () => DurableProfileStateMutation<T>
  keepOnWriteFailure: boolean
  runner: DurableMutationBatchRunner
  enqueueOp: (operation: () => Promise<void>, waitBefore?: Promise<void>) => Promise<void>
}): Promise<T> {
  const { context, mutate, keepOnWriteFailure, runner, enqueueOp } = args
  const { runtime } = context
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
  const openBatch = context.queuedMutationBatch
  if (canJoinDurableMutationBatch(openBatch, keepOnWriteFailure)) {
    openBatch.entries.push(entry)
    if (runtime.pendingSnapshotFileWork) {
      openBatch.pendingSnapshotFileWork = runtime.pendingSnapshotFileWork
    }
  } else {
    const previousAdmission = context.admissionTail
    const batch: QueuedDurableMutationBatch = {
      entries: [entry],
      keepOnWriteFailure,
      pendingSnapshotFileWork: runtime.pendingSnapshotFileWork
    }
    const batchOp = enqueueOp(
      () => executeDurableMutationBatch(context, batch, runner),
      previousAdmission
    )
    trackAdmission(context, batchOp)
    context.queuedMutationBatch = batch
  }
  noteRequestWrite(write)
  return write
}

export function trackAdmission(
  context: PrimaryStateWriteOperationsContext,
  op: Promise<unknown>
): void {
  const tracked = op
    .then(
      () => {},
      () => {}
    )
    .finally(() => {
      if (context.admissionTail === tracked) {
        context.admissionTail = undefined
      }
    })
  context.admissionTail = tracked
}

/** Arm or shorten the coalescing write-behind timer (150ms debounce, 1s max wait; or capped retry backoff). */
export function scheduleWriteBehindTimer(
  context: PrimaryStateWriteOperationsContext,
  onFire: () => void,
  retry = false
): void {
  const { runtime } = context
  if (runtime.quitFlushStarted || runtime.profileMaintenancePending || runtime.writesFrozen) {
    return
  }
  if (retry && runtime.writeTimer) {
    return
  }
  const now = Date.now()
  runtime.firstPendingSaveAt ??= now
  if (runtime.writeTimer) {
    clearTimeout(runtime.writeTimer)
  }
  let delay: number
  if (retry) {
    delay = nextRetryDelayMs(context.writeRetryDelayMs ?? 0, {
      minMs: LAYOUT_WRITE_BEHIND_RETRY_MS,
      maxMs: LAYOUT_WRITE_BEHIND_RETRY_MAX_MS
    })
    context.writeRetryDelayMs = delay
  } else {
    delay = Math.min(
      LAYOUT_WRITE_BEHIND_DEBOUNCE_MS,
      Math.max(0, runtime.firstPendingSaveAt + LAYOUT_WRITE_BEHIND_MAX_WAIT_MS - now)
    )
  }
  runtime.writeTimerKind = 'layout'
  runtime.writeTimer = setTimeout(() => {
    runtime.writeTimer = null
    runtime.writeTimerKind = null
    runtime.firstPendingSaveAt = null
    onFire()
  }, delay)
}

/** True when a failed write-behind flush still has unsaved edits on a recoverable writer. */
export function shouldRetryFailedWriteBehind(
  context: PrimaryStateWriteOperationsContext,
  error: unknown
): boolean {
  const { runtime } = context
  if (
    runtime.writesFrozen ||
    runtime.quitFlushStarted ||
    runtime.profileMaintenancePending ||
    runtime.fatalMutationError !== null ||
    runtime.lastDurableWriteGeneration >= runtime.writeGeneration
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
function assertAuthorityWritableForWriteBehind(authority: AsyncProfileStateAuthority): void {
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
  const { runtime } = context
  // Close any open save-first batch so later save-first writes cannot overtake this edit.
  context.queuedMutationBatch = undefined
  context.queuedSnapshot = undefined

  const finalizeMutation = (mutation: DurableProfileStateMutation<T>): T => {
    if (
      mutation.persist !== false &&
      !(
        mutation.persist === 'if-dirty' &&
        runtime.lastDurableWriteGeneration >= runtime.writeGeneration
      )
    ) {
      runtime.writeGeneration++
      scheduleFlush()
    }
    return mutation.value
  }

  const previousAdmission = context.admissionTail
  if (!previousAdmission && !runtime.pendingSnapshotFileWork) {
    if (runtime.fatalMutationError) {
      return Promise.reject(runtime.fatalMutationError)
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
      trackAdmission(context, stopped)
      noteRequestWrite(stopped)
      return stopped
    }
    return Promise.resolve(finalizeMutation(mutation))
  }

  const applyInMemory = async (): Promise<T> => {
    if (runtime.writesFrozen || runtime.quitFlushStarted || runtime.profileMaintenancePending) {
      throw new Error('Cannot mutate finalized profile persistence')
    }
    if (runtime.fatalMutationError) {
      throw runtime.fatalMutationError
    }
    if (runtime.profileStateAuthority?.asynchronous) {
      assertAuthorityWritableForWriteBehind(runtime.profileStateAuthority)
    }
    if (runtime.pendingSnapshotFileWork) {
      await runtime.pendingSnapshotFileWork
    }
    if (runtime.writesFrozen || runtime.quitFlushStarted || runtime.profileMaintenancePending) {
      throw new Error('Cannot mutate finalized profile persistence')
    }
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
  trackAdmission(context, write)
  noteRequestWrite(write)
  return write
}
