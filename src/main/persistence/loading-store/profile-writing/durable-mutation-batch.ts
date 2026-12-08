import { profileStateWriterFailureOutcome } from '../../profile-state/writer/profile-state-writer-errors'
import type { DurableProfileStateMutation } from '../store-runtime-state'
import {
  capturePartitionRefs,
  diffHeldLayouts,
  diffPartitionSessions,
  restorePartitionRefs,
  rollbackBatchItemsInReverse,
  type PartitionHeldChange,
  type PartitionSessionChange
} from './durable-mutation-rollback'
import type {
  AdmittedDurableMutation,
  PrimaryStateWriteOperationsContext,
  QueuedDurableMutationBatch,
  QueuedDurableMutationEntry
} from './primary-state-write-context'
import { stopAfterFailedPrimaryStateMutation } from './primary-state-write-runtime'
import { writeToDiskSync } from './primary-state-write-sync'

/** Bound group-commit batches by count and apply time so bursts yield without blocking main. */
export const MAX_DURABLE_MUTATION_BATCH_SIZE = 64
export const MAX_DURABLE_MUTATION_BATCH_APPLY_MS = 50

export type DurableMutationBatchRunner = {
  runAdmittedCallback: <T>(
    phase: 'mutate' | 'rollback',
    callback: () => T,
    writtenOf?: (
      result: T
    ) => Pick<DurableProfileStateMutation<unknown>, 'writtenHostIds' | 'writtenWorkspaces'>
  ) => T
  writeAsync: () => Promise<boolean>
}

type AppliedBatchEntry = {
  entry: QueuedDurableMutationEntry
  mutation: AdmittedDurableMutation
  sessionChanges: readonly PartitionSessionChange[]
  heldChanges: readonly PartitionHeldChange[]
}

export function canJoinDurableMutationBatch(
  batch: QueuedDurableMutationBatch | undefined,
  keepOnWriteFailure: boolean
): batch is QueuedDurableMutationBatch {
  return (
    batch !== undefined &&
    batch.entries.length < MAX_DURABLE_MUTATION_BATCH_SIZE &&
    !(keepOnWriteFailure && batch.hasRollbackable)
  )
}

async function commitAppliedChunk(
  context: PrimaryStateWriteOperationsContext,
  applied: readonly AppliedBatchEntry[],
  runner: DurableMutationBatchRunner
): Promise<void> {
  const { runtime } = context
  const requiredGeneration = runtime.writeGeneration
  try {
    const captured = runtime.profileStateAuthority?.asynchronous
      ? await runner.writeAsync()
      : writeToDiskSync(context, { expectedGeneration: requiredGeneration })
    if (!captured || runtime.lastDurableWriteGeneration < requiredGeneration) {
      throw new Error('Profile mutation changed while preparing its durable snapshot')
    }
  } catch (error) {
    if (profileStateWriterFailureOutcome(error) !== 'indeterminate') {
      const hasRollback = applied.some(({ mutation }) => mutation.rollback !== undefined)
      if (hasRollback) {
        try {
          runner.runAdmittedCallback('rollback', () => {
            rollbackBatchItemsInReverse(
              runtime,
              applied.map(({ mutation, sessionChanges, heldChanges }) => ({
                rollback: mutation.rollback,
                sessionChanges,
                heldChanges
              }))
            )
          })
        } catch (rollbackError) {
          await stopAfterFailedPrimaryStateMutation(runtime, rollbackError)
          for (const { entry } of applied) {
            entry.reject(rollbackError)
          }
          throw rollbackError
        }
      }
    }
    for (const { entry } of applied) {
      entry.reject(error)
    }
    throw error
  }
  for (const { mutation } of applied) {
    mutation.resolve()
  }
}

/** Apply queued mutations in FIFO order in bounded chunks, persisting once per chunk. */
export async function executeDurableMutationBatch(
  context: PrimaryStateWriteOperationsContext,
  batch: QueuedDurableMutationBatch,
  runner: DurableMutationBatchRunner
): Promise<void> {
  const { runtime } = context
  if (context.queuedMutationBatch === batch) {
    context.queuedMutationBatch = undefined
  }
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
      if (runtime.fatalMutationError) {
        throw runtime.fatalMutationError
      }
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
    const chunkStartedAt = Date.now()
    let chunkEntries = 0
    while (cursor < batch.entries.length) {
      if (chunkEntries > 0 && Date.now() - chunkStartedAt >= MAX_DURABLE_MUTATION_BATCH_APPLY_MS) {
        break
      }
      const entry = batch.entries[cursor]!
      const beforeRefs = capturePartitionRefs(runtime)
      const dirtyBefore = runtime.dirtyProfileStateDomains
        ? new Set(runtime.dirtyProfileStateDomains)
        : null
      const generationBefore = runtime.writeGeneration
      let mutation: AdmittedDurableMutation
      try {
        mutation = entry.admit((callback) =>
          runner.runAdmittedCallback('mutate', callback, (result) => result)
        )
      } catch (error) {
        if (needsWrite) {
          const afterThrowRefs = capturePartitionRefs(runtime)
          const threwAfterMutatingRefs =
            diffPartitionSessions(beforeRefs, afterThrowRefs).length > 0 ||
            diffHeldLayouts(beforeRefs, afterThrowRefs).length > 0
          runtime.dirtyProfileStateDomains = dirtyBefore
          runtime.writeGeneration = generationBefore
          if (threwAfterMutatingRefs) {
            runner.runAdmittedCallback('rollback', () => restorePartitionRefs(runtime, beforeRefs))
          }
          // Persist the clean prefix that applied before the throwing entry so those entries are not lost.
          await commitAppliedChunk(context, applied, runner).catch(() => {})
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
      const afterRefs = capturePartitionRefs(runtime)
      const sessionChanges = diffPartitionSessions(beforeRefs, afterRefs)
      const heldChanges = diffHeldLayouts(beforeRefs, afterRefs)
      const skipPersist =
        mutation.persist === false ||
        (mutation.persist === 'if-dirty' &&
          !needsWrite &&
          runtime.lastDurableWriteGeneration >= runtime.writeGeneration)
      if (!needsWrite && skipPersist) {
        mutation.resolve()
        continue
      }
      if (
        !entry.keepOnWriteFailure &&
        mutation.persist !== false &&
        !mutation.rollback &&
        sessionChanges.length > 0 &&
        applied.some((prior) => prior.mutation.rollback !== undefined)
      ) {
        console.warn(
          '[persistence] durable mutation without rollback joined a rollbackable batch without keepOnWriteFailure'
        )
      }
      if (mutation.persist !== false) {
        needsWrite = true
        // Advance immediately so later mutations in the same chunk see non-durable state.
        runtime.writeGeneration++
      }
      applied.push({ entry, mutation, sessionChanges, heldChanges })
    }
    if (!needsWrite) {
      continue
    }
    try {
      await commitAppliedChunk(context, applied, runner)
    } catch (error) {
      if (!hasWriteError) {
        hasWriteError = true
        firstWriteError = error
      }
    }
  }
  if (hasWriteError) {
    throw firstWriteError
  }
}
