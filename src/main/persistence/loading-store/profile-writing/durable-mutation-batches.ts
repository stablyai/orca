// Durable mutations queued behind an in-flight write share its successor: one write, applied in arrival order.
import { profileStateWriterFailureOutcome } from '../../profile-state/writer/profile-state-writer-errors'
import type { DurableProfileStateMutation } from '../store-runtime-state'
import {
  stopAfterFailedPrimaryStateMutation,
  type PrimaryStateWriteOperationsRuntime
} from './primary-state-write-runtime'

/** A mutation waiting for its batch; `admit` applies it in memory. */
export type QueuedDurableMutation = {
  admit: () => AdmittedDurableMutation
  reject: (error: unknown) => void
}

type AdmittedDurableMutation = Pick<
  DurableProfileStateMutation<unknown>,
  'persist' | 'rollback'
> & {
  settle: () => void
}

export function queuedDurableMutation<T>(
  mutate: () => DurableProfileStateMutation<T>,
  admit: (mutate: () => DurableProfileStateMutation<T>) => DurableProfileStateMutation<T>
): { queued: QueuedDurableMutation; promise: Promise<T> } {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((accept, refuse) => {
    resolve = accept
    reject = refuse
  })
  return {
    promise,
    queued: {
      admit: () => {
        const mutation = admit(mutate)
        return {
          persist: mutation.persist,
          rollback: mutation.rollback,
          settle: () => resolve(mutation.value)
        }
      },
      reject
    }
  }
}

/** Results settle in arrival order once the batch's write is decided. */
export async function runDurableMutationBatch(
  batch: readonly QueuedDurableMutation[],
  runtime: PrimaryStateWriteOperationsRuntime,
  operations: {
    rollback: (rollback: () => void) => void
    /** Resolves true once the batch's generation is durable. */
    write: (requiredGeneration: number) => Promise<boolean>
  }
): Promise<void> {
  const admitted: { queued: QueuedDurableMutation; mutation: AdmittedDurableMutation }[] = []
  const written = new Set<AdmittedDurableMutation>()
  const settle = (failure?: unknown): void => {
    for (const { queued, mutation } of admitted) {
      if (failure !== undefined && written.has(mutation)) {
        queued.reject(failure)
      } else {
        mutation.settle()
      }
    }
  }
  for (const [index, queued] of batch.entries()) {
    let mutation: AdmittedDurableMutation
    try {
      mutation = queued.admit()
    } catch (error) {
      await stopAfterFailedPrimaryStateMutation(runtime, error)
      // Saving is frozen, so earlier writes in this batch can never become durable.
      settle(error)
      queued.reject(error)
      for (const later of batch.slice(index + 1)) {
        later.reject(new Error('Cannot mutate finalized profile persistence'))
      }
      throw error
    }
    admitted.push({ queued, mutation })
    const clean =
      mutation.persist === 'if-dirty' &&
      written.size === 0 &&
      runtime.lastDurableWriteGeneration >= runtime.writeGeneration
    if (mutation.persist !== false && !clean) {
      written.add(mutation)
    }
  }
  if (written.size === 0) {
    settle()
    return
  }
  runtime.writeGeneration++
  const requiredGeneration = runtime.writeGeneration
  try {
    if (
      !(await operations.write(requiredGeneration)) ||
      runtime.lastDurableWriteGeneration < requiredGeneration
    ) {
      throw new Error('Profile mutation changed while preparing its durable snapshot')
    }
  } catch (error) {
    const failure = await rolledBack(error, admitted, written, runtime, operations.rollback)
    settle(failure)
    throw failure
  }
  settle()
}

/** Newest first: each restore applies only while its own write is still current, so older ones need newer ones undone. */
async function rolledBack(
  error: unknown,
  admitted: readonly { mutation: AdmittedDurableMutation }[],
  written: ReadonlySet<AdmittedDurableMutation>,
  runtime: PrimaryStateWriteOperationsRuntime,
  rollback: (rollback: () => void) => void
): Promise<unknown> {
  if (profileStateWriterFailureOutcome(error) === 'indeterminate') {
    return error
  }
  for (const { mutation } of admitted.toReversed()) {
    if (!written.has(mutation) || !mutation.rollback) {
      continue
    }
    try {
      rollback(mutation.rollback)
    } catch (rollbackError) {
      await stopAfterFailedPrimaryStateMutation(runtime, rollbackError)
      return rollbackError
    }
  }
  return error
}
