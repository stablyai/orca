import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { writeSelectiveProfileState } from './profile-state-selective-write'
import type { PrimaryStateWriteOperationsContext } from './primary-state-write-context'
import {
  canReuseDurableProfileState,
  markPrimaryStateWriteDurable,
  markSessionDomainsDurable
} from './primary-state-write-runtime'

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
  const committedDomains =
    runtime.dirtyProfileStateDomains === null ? null : [...runtime.dirtyProfileStateDomains]
  let selective: ReturnType<typeof writeSelectiveProfileState>
  try {
    selective = writeSelectiveProfileState(
      authority,
      serialization,
      runtime.dirtyProfileStateDomains,
      { kind: 'replace', runs: currentRuns },
      isCurrent
    )
  } catch (error) {
    runtime.automationRunsChanges.markReplace()
    throw error
  }
  if (selective.handled) {
    if (selective.aborted) {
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
    markSessionDomainsDurable(runtime, committedDomains)
    if (ORCA_LAYOUT_OWNER_IS_MAIN && (!isCurrent || isCurrent())) {
      if (runtime.writeTimer) {
        clearTimeout(runtime.writeTimer)
        runtime.writeTimer = null
      }
      runtime.writeTimerKind = null
      runtime.firstPendingSaveAt = null
    }
    authority.scheduleBackup?.()
    return true
  }
  const built = serialization.buildStateToSave(
    authority.writeCompleteSerializedDomains !== undefined
  )
  const { stateHash, protectedSecretUpdates } = built
  if (isCurrent && !isCurrent()) {
    return false
  }
  // The authority fences the revision even when the complete state is unchanged.
  if (canReuseDurableProfileState(runtime, stateHash)) {
    runtime.dirtyProfileStateDomains = new Set()
    runtime.automationRunsChanges.acknowledgeReplace(currentRuns, runtime.state.automationRuns)
    markPrimaryStateWriteDurable(runtime, opts.expectedGeneration ?? runtime.writeGeneration)
    markSessionDomainsDurable(runtime, null)
    return true
  }
  try {
    if (built.domains && authority.writeCompleteSerializedDomains) {
      authority.writeCompleteSerializedDomains(built.domains)
    } else {
      authority.writeSerializedState(built.payload)
    }
  } catch (error) {
    runtime.automationRunsChanges.markReplace()
    throw error
  }
  runtime.dirtyProfileStateDomains = new Set()
  runtime.automationRunsChanges.acknowledgeReplace(currentRuns, runtime.state.automationRuns)
  if (!isCurrent || isCurrent()) {
    runtime.lastWrittenStateHash = stateHash
    runtime.protectedSecrets.commitRetentionUpdates(protectedSecretUpdates)
    if (ORCA_LAYOUT_OWNER_IS_MAIN) {
      if (runtime.writeTimer) {
        clearTimeout(runtime.writeTimer)
        runtime.writeTimer = null
      }
      runtime.writeTimerKind = null
      runtime.firstPendingSaveAt = null
    }
  } else {
    runtime.lastWrittenStateHash = null
  }
  markPrimaryStateWriteDurable(runtime, opts.expectedGeneration ?? runtime.writeGeneration)
  markSessionDomainsDurable(runtime, null)
  authority.scheduleBackup?.()
  return true
}
