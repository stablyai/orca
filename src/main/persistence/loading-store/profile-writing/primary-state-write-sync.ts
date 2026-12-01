import { writeSelectiveProfileState } from './profile-state-selective-write'
import type { PrimaryStateWriteOperationsContext } from './primary-state-write-context'
import {
  canReuseDurableProfileState,
  markPrimaryStateWriteDurable
} from './primary-state-write-runtime'
import { isAutomationRunsPatchFallbackError } from '../../profile-state/automation-runs/profile-state-automation-runs-patch'

export function writeToDiskSync(
  context: PrimaryStateWriteOperationsContext,
  opts: { expectedGeneration?: number } = {}
): boolean {
  const { runtime, serialization } = context
  if (runtime.fatalMutationError) {
    throw runtime.fatalMutationError
  }
  if (runtime.writesFrozen) {
    return false
  }
  const authority = runtime.profileStateAuthority
  if (!authority) {
    throw new Error('Writable Store construction requires a SQLite profile-state authority')
  }
  if (authority.asynchronous) {
    throw new Error('Live profile persistence requires an awaited flush')
  }
  const isCurrent =
    opts.expectedGeneration === undefined
      ? undefined
      : () => runtime.writeGeneration === opts.expectedGeneration
  const currentRuns = runtime.state.automationRuns
  const capturedRuns = runtime.automationRunsChanges.capture(currentRuns)
  let selective: ReturnType<typeof writeSelectiveProfileState>
  try {
    selective = writeSelectiveProfileState(
      authority,
      serialization,
      runtime.dirtyProfileStateDomains,
      capturedRuns,
      isCurrent
    )
  } catch (error) {
    if (isAutomationRunsPatchFallbackError(error)) {
      runtime.automationRunsChanges.markReplace()
      runtime.dirtyProfileStateDomains?.add('automationRuns')
      selective = writeSelectiveProfileState(
        authority,
        serialization,
        runtime.dirtyProfileStateDomains,
        { kind: 'replace', runs: currentRuns },
        isCurrent
      )
    } else {
      runtime.automationRunsChanges.restore(capturedRuns, runtime.state.automationRuns, false)
      throw error
    }
  }
  if (selective.handled) {
    if (selective.aborted) {
      runtime.automationRunsChanges.restore(capturedRuns, runtime.state.automationRuns, false)
      return false
    }
    if (selective.replacedAutomationRuns !== undefined) {
      runtime.automationRunsChanges.acknowledgeReplace(
        selective.replacedAutomationRuns,
        runtime.state.automationRuns
      )
    }
    runtime.lastWrittenStateHash = null
    runtime.protectedSecrets.commitRetentionUpdates(selective.protectedSecretUpdates)
    markPrimaryStateWriteDurable(runtime, opts.expectedGeneration ?? runtime.writeGeneration)
    authority.scheduleBackup?.()
    return true
  }
  const built = serialization.buildStateToSave(
    authority.writeCompleteSerializedDomains !== undefined
  )
  const { stateHash, protectedSecretUpdates } = built
  if (isCurrent && !isCurrent()) {
    runtime.automationRunsChanges.restore(capturedRuns, runtime.state.automationRuns, false)
    return false
  }
  // The authority fences the revision even when the complete state is unchanged.
  if (canReuseDurableProfileState(runtime, stateHash)) {
    runtime.dirtyProfileStateDomains = new Set()
    runtime.automationRunsChanges.acknowledgeReplace(currentRuns, runtime.state.automationRuns)
    markPrimaryStateWriteDurable(runtime, opts.expectedGeneration ?? runtime.writeGeneration)
    return true
  }
  try {
    if (built.domains && authority.writeCompleteSerializedDomains) {
      authority.writeCompleteSerializedDomains(built.domains)
    } else {
      authority.writeSerializedState(built.payload)
    }
  } catch (error) {
    runtime.automationRunsChanges.restore(capturedRuns, runtime.state.automationRuns, false)
    throw error
  }
  runtime.dirtyProfileStateDomains = new Set()
  runtime.automationRunsChanges.acknowledgeReplace(currentRuns, runtime.state.automationRuns)
  if (!isCurrent || isCurrent()) {
    runtime.lastWrittenStateHash = stateHash
    runtime.protectedSecrets.commitRetentionUpdates(protectedSecretUpdates)
  } else {
    runtime.lastWrittenStateHash = null
  }
  markPrimaryStateWriteDurable(runtime, opts.expectedGeneration ?? runtime.writeGeneration)
  authority.scheduleBackup?.()
  return true
}
