import { invalidateCachedSessionRefs } from '#shared/workspace-layout/persistence/workspace-layout-session-refs-cache'
import { profileStateWriterFailureOutcome } from '../../profile-state/writer/profile-state-writer-errors'
import type { DurableProfileStateMutation } from '../store-runtime-state'
import type { PrimaryStateWriteOperationsContext } from './primary-state-write-context'
import { stopAfterFailedPrimaryStateMutation } from './primary-state-write-runtime'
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
  const { changes } = runtime
  if (runtime.profileStateAuthority?.asynchronous) {
    runtime.profileStateAuthority.assertWritable()
  }
  let mutation: DurableProfileStateMutation<T>
  try {
    mutation = runner.runAdmittedCallback('mutate', mutate, (result) => result)
  } catch (error) {
    await stopAfterFailedPrimaryStateMutation(runtime, error)
    throw error
  }
  if (mutation.persist === false || (mutation.persist === 'if-dirty' && changes.isDurable)) {
    return mutation.value
  }
  changes.recordEditTo(changes.dirtyDomains)
  const requiredGeneration = changes.generation
  try {
    const captured = runtime.profileStateAuthority?.asynchronous
      ? await runner.writeAsync()
      : writeToDiskSync(context, { expectedGeneration: requiredGeneration })
    if (!captured || changes.durableGeneration < requiredGeneration) {
      throw new Error('Profile mutation changed while preparing its durable snapshot')
    }
  } catch (error) {
    if (
      runtime.workerPermissions.inFlightPermissionMask &&
      profileStateWriterFailureOutcome(error) === 'indeterminate'
    ) {
      runtime.workerPermissions.authorityUncertain = true
    }
    if (
      (mutation.rollbackOnIndeterminate ||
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
