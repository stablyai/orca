import { pendingAudience } from '../profile-preferences/android-audience'
import { invalidateCachedSessionRefs } from '../../../../shared/workspace-layout/persistence/workspace-layout-session-refs-cache'
import { profileStateWriterFailureOutcome } from '../../profile-state/writer/profile-state-writer-errors'
import type { DurableProfileStateMutation } from '../store-runtime-state'
import type { PrimaryStateWriteOperationsContext } from './primary-state-write-context'
import {
  markNonLayoutSessionWrite,
  stopAfterFailedPrimaryStateMutation
} from './primary-state-write-runtime'
import { writeToDiskSync } from './primary-state-write-sync'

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

/** Exact one-at-a-time durable mutation path (used for non-batchable solo barriers). */
export async function executeSingleDurableMutation<T>(
  context: PrimaryStateWriteOperationsContext,
  mutate: () => DurableProfileStateMutation<T>,
  runner: DurableMutationBatchRunner
): Promise<T> {
  const { runtime } = context
  if (runtime.profileStateAuthority?.asynchronous) {
    runtime.profileStateAuthority.assertWritable()
  }
  let mutation: DurableProfileStateMutation<T>
  let audienceChanged: boolean
  try {
    const previousAudience = pendingAudience(runtime)
    mutation = runner.runAdmittedCallback('mutate', mutate, (result) => result)
    audienceChanged = pendingAudience(runtime) !== previousAudience
  } catch (error) {
    await stopAfterFailedPrimaryStateMutation(runtime, error)
    throw error
  }
  if (
    mutation.persist === false ||
    (mutation.persist === 'if-dirty' &&
      runtime.lastDurableWriteGeneration >= runtime.writeGeneration)
  ) {
    return mutation.value
  }
  runtime.writeGeneration++
  markNonLayoutSessionWrite(runtime, runtime.dirtyProfileStateDomains)
  const requiredGeneration = runtime.writeGeneration
  try {
    const captured = runtime.profileStateAuthority?.asynchronous
      ? await runner.writeAsync()
      : writeToDiskSync(context, { expectedGeneration: requiredGeneration })
    if (!captured || runtime.lastDurableWriteGeneration < requiredGeneration) {
      throw new Error('Profile mutation changed while preparing its durable snapshot')
    }
  } catch (error) {
    if (
      (audienceChanged ||
        mutation.rollbackOnIndeterminate ||
        profileStateWriterFailureOutcome(error) !== 'indeterminate') &&
      mutation.rollback
    ) {
      try {
        runner.runAdmittedCallback('rollback', mutation.rollback)
      } catch (rollbackError) {
        await stopAfterFailedPrimaryStateMutation(runtime, rollbackError)
        throw rollbackError
      } finally {
        if (mutation.writtenHostIds) {
          for (const hostId of mutation.writtenHostIds) {
            invalidateCachedSessionRefs(hostId)
          }
        } else {
          invalidateCachedSessionRefs()
        }
      }
    }
    throw error
  }
  return mutation.value
}
