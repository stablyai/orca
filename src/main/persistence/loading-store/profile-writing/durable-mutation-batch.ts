import { profileStateWriterFailureOutcome } from '../../profile-state/writer/profile-state-writer-errors'
import {
  capturePartitionRefs,
  invalidateChangedPartitionRefs,
  partitionRefsChanged,
  restorePartitionRefs
} from './durable-mutation-partition-refs'
import type { DurableMutationBatchRunner } from './durable-mutation-single'
import type { PrimaryStateWriteOperationsContext } from './primary-state-write-context'
import type {
  AdmittedDurableMutation,
  QueuedDurableMutationBatch,
  QueuedDurableMutationEntry
} from './profile-write-queue'
import { stopAfterFailedPrimaryStateMutation } from './primary-state-write-runtime'
import { writeToDiskSync } from './primary-state-write-sync'

/** Bound group-commit batches by count and apply time so bursts yield without blocking main. */
export const MAX_DURABLE_MUTATION_BATCH_SIZE = 64
export const MAX_DURABLE_MUTATION_BATCH_APPLY_MS = 50

type AppliedBatchEntry = {
  entry: QueuedDurableMutationEntry
  mutation: AdmittedDurableMutation
}

type CommitChunkFailure = {
  error: unknown
  replayEntries: readonly QueuedDurableMutationEntry[]
}

export function canJoinDurableMutationBatch(
  batch: QueuedDurableMutationBatch | undefined,
  keepOnWriteFailure: boolean
): batch is QueuedDurableMutationBatch {
  return (
    batch !== undefined &&
    batch.keepOnWriteFailure === keepOnWriteFailure &&
    batch.entries.length < MAX_DURABLE_MUTATION_BATCH_SIZE
  )
}

async function commitAppliedChunk(
  context: PrimaryStateWriteOperationsContext,
  applied: readonly AppliedBatchEntry[],
  runner: DurableMutationBatchRunner
): Promise<CommitChunkFailure | null> {
  const { runtime } = context
  const requiredGeneration = runtime.changes.generation
  try {
    const captured = runtime.profileStateAuthority?.asynchronous
      ? await runner.writeAsync()
      : writeToDiskSync(context, { expectedGeneration: requiredGeneration })
    if (!captured || runtime.changes.durableGeneration < requiredGeneration) {
      throw new Error('Profile mutation changed while preparing its durable snapshot')
    }
  } catch (error) {
    if (profileStateWriterFailureOutcome(error) !== 'indeterminate') {
      const hasRollback = applied.some(({ mutation }) => mutation.rollback !== undefined)
      if (hasRollback) {
        const beforeRollback = capturePartitionRefs(runtime)
        try {
          runner.runAdmittedCallback('rollback', () => {
            for (let index = applied.length - 1; index >= 0; index--) {
              applied[index]!.mutation.rollback?.()
            }
          })
        } catch (rollbackError) {
          await stopAfterFailedPrimaryStateMutation(runtime, rollbackError)
          for (const { entry } of applied) {
            entry.reject(rollbackError)
          }
          throw rollbackError
        } finally {
          invalidateChangedPartitionRefs(runtime, beforeRollback)
        }
      }
      const replayEntries: QueuedDurableMutationEntry[] = []
      for (const { entry, mutation } of applied) {
        if (mutation.persist === false) {
          replayEntries.push(entry)
        } else {
          entry.reject(error)
        }
      }
      return { error, replayEntries }
    }
    for (const { entry } of applied) {
      entry.reject(error)
    }
    return { error, replayEntries: [] }
  }
  for (const { mutation } of applied) {
    mutation.resolve()
  }
  return null
}

/** Apply opt-in batchable mutations in FIFO order in bounded chunks, persisting once per chunk. */
export async function executeDurableMutationBatch(
  context: PrimaryStateWriteOperationsContext,
  batch: QueuedDurableMutationBatch,
  runner: DurableMutationBatchRunner
): Promise<void> {
  const { runtime, queue } = context
  const { admission, changes } = runtime
  queue.closeBatch(batch)
  if (batch.pendingSnapshotFileWork) {
    try {
      await batch.pendingSnapshotFileWork
    } catch (error) {
      for (const entry of batch.entries) {
        entry.reject(error)
      }
      throw error
    }
  }
  let cursor = 0
  let hasWriteError = false
  let firstWriteError: unknown
  while (cursor < batch.entries.length) {
    try {
      admission.assertNoFatalError()
      if (runtime.profileStateAuthority?.asynchronous) {
        runtime.profileStateAuthority.assertWritable()
      }
    } catch (error) {
      for (let rest = cursor; rest < batch.entries.length; rest++) {
        batch.entries[rest]!.reject(error)
      }
      throw error
    }
    const applied: AppliedBatchEntry[] = []
    let needsWrite = false
    const chunkStartedAt = performance.now()
    let chunkEntries = 0
    while (cursor < batch.entries.length) {
      if (
        chunkEntries > 0 &&
        performance.now() - chunkStartedAt >= MAX_DURABLE_MUTATION_BATCH_APPLY_MS
      ) {
        break
      }
      const entry = batch.entries[cursor]!
      const before = needsWrite
        ? { refs: capturePartitionRefs(runtime), changes: changes.point() }
        : null
      let mutation: AdmittedDurableMutation
      try {
        mutation = entry.admit((callback) =>
          runner.runAdmittedCallback('mutate', callback, (result) => result)
        )
      } catch (error) {
        if (before) {
          changes.rewind(before.changes)
          if (partitionRefsChanged(runtime, before.refs)) {
            runner.runAdmittedCallback('rollback', () => restorePartitionRefs(runtime, before.refs))
          }
          // Persist the clean prefix that applied before the throwing entry so those entries are not lost.
          const prefixFailure = await commitAppliedChunk(context, applied, runner).catch(() => null)
          if (prefixFailure) {
            for (const replayEntry of prefixFailure.replayEntries) {
              replayEntry.reject(prefixFailure.error)
            }
          }
        }
        await stopAfterFailedPrimaryStateMutation(runtime, error)
        entry.reject(error)
        const finalized = new Error('Cannot mutate finalized profile persistence')
        for (let rest = cursor + 1; rest < batch.entries.length; rest++) {
          batch.entries[rest]!.reject(finalized)
        }
        throw error
      }
      cursor++
      chunkEntries++
      const skipPersist =
        mutation.persist === false ||
        (mutation.persist === 'if-dirty' && !needsWrite && changes.isDurable)
      if (!needsWrite && skipPersist) {
        mutation.resolve()
        continue
      }
      if (mutation.persist !== false) {
        needsWrite = true
        // Advance immediately so later mutations in the same chunk see non-durable state.
        changes.recordEditTo(changes.dirtyDomains)
      }
      applied.push({ entry, mutation })
    }
    if (!needsWrite) {
      continue
    }
    const failure = await commitAppliedChunk(context, applied, runner)
    if (failure) {
      if (!hasWriteError) {
        hasWriteError = true
        firstWriteError = failure.error
      }
      if (failure.replayEntries.length > 0) {
        batch.entries.splice(cursor, 0, ...failure.replayEntries)
      }
    }
  }
  if (hasWriteError) {
    throw firstWriteError
  }
}
