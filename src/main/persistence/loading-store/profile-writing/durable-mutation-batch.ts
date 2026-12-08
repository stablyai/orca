import { profileStateWriterFailureOutcome } from '../../profile-state/writer/profile-state-writer-errors'
import type { DurableProfileStateMutation } from '../store-runtime-state'
import type {
  AdmittedDurableMutation,
  PrimaryStateWriteOperationsContext,
  QueuedDurableMutationBatch,
  QueuedDurableMutationEntry
} from './primary-state-write-context'
import { stopAfterFailedPrimaryStateMutation } from './primary-state-write-runtime'
import { writeToDiskSync } from './primary-state-write-sync'

/** Bound group-commit batches so a burst yields between writes and caps rollback work. */
export const MAX_DURABLE_MUTATION_BATCH_SIZE = 256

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

/** Apply every queued mutation in FIFO order, persist once, and roll back in reverse on failure. */
export async function executeDurableMutationBatch(
  context: PrimaryStateWriteOperationsContext,
  batch: QueuedDurableMutationBatch,
  runner: DurableMutationBatchRunner
): Promise<void> {
  const { runtime } = context
  if (context.queuedMutationBatch === batch) {
    context.queuedMutationBatch = undefined
  }
  try {
    if (runtime.fatalMutationError) {
      throw runtime.fatalMutationError
    }
    if (runtime.profileStateAuthority?.asynchronous) {
      runtime.profileStateAuthority.assertWritable()
    }
  } catch (error) {
    for (const entry of batch.entries) {
      entry.reject(error)
    }
    throw error
  }
  const applied: { entry: QueuedDurableMutationEntry; mutation: AdmittedDurableMutation }[] = []
  let needsWrite = false
  for (let index = 0; index < batch.entries.length; index++) {
    const entry = batch.entries[index]!
    let mutation: AdmittedDurableMutation
    try {
      mutation = entry.admit((callback) =>
        runner.runAdmittedCallback('mutate', callback, (result) => result)
      )
    } catch (error) {
      await stopAfterFailedPrimaryStateMutation(runtime, error)
      for (const prior of applied) {
        prior.entry.reject(error)
      }
      entry.reject(error)
      const finalized = new Error('Cannot mutate finalized profile persistence')
      for (let rest = index + 1; rest < batch.entries.length; rest++) {
        batch.entries[rest]!.reject(finalized)
      }
      throw error
    }
    const skipPersist =
      mutation.persist === false ||
      (mutation.persist === 'if-dirty' &&
        !needsWrite &&
        runtime.lastDurableWriteGeneration >= runtime.writeGeneration)
    if (!needsWrite && skipPersist) {
      mutation.resolve()
      continue
    }
    if (mutation.persist !== false) {
      needsWrite = true
      // Advance immediately so later mutations in the same batch see non-durable state.
      runtime.writeGeneration++
    }
    applied.push({ entry, mutation })
  }
  if (!needsWrite) {
    return
  }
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
      const rollbacks: (() => void)[] = []
      for (let index = applied.length - 1; index >= 0; index--) {
        const rollback = applied[index]!.mutation.rollback
        if (rollback) {
          rollbacks.push(rollback)
        }
      }
      if (rollbacks.length > 0) {
        try {
          runner.runAdmittedCallback('rollback', () => {
            for (const rollback of rollbacks) {
              rollback()
            }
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
