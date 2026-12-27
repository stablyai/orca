import { permissionSnapshot } from '../profile-preferences/worker-permission-commit-state'
import { writeSelectiveProfileState } from './profile-state-selective-write'
import type { PrimaryStateWriteOperationsContext } from './primary-state-write-context'
import { canReuseDurableProfileState } from './primary-state-write-runtime'

export function writeToDiskSync(
  context: PrimaryStateWriteOperationsContext,
  opts: { expectedGeneration?: number } = {}
): boolean {
  const { runtime, serialization } = context
  const { admission, automationRunsChanges, changes, saveTimer } = runtime
  admission.assertNoFatalError()
  if (admission.writesFrozen) {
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
      : () => changes.generation === opts.expectedGeneration
  const currentRuns = runtime.state.automationRuns
  const committedDomains = changes.dirtyDomains
  const permissions = permissionSnapshot(runtime.state.settings)
  let selective: ReturnType<typeof writeSelectiveProfileState>
  try {
    selective = writeSelectiveProfileState(
      authority,
      serialization,
      committedDomains,
      { kind: 'replace', runs: currentRuns },
      isCurrent
    )
  } catch (error) {
    automationRunsChanges.markReplace()
    throw error
  }
  if (selective.handled) {
    if (selective.aborted) {
      return false
    }
    if (committedDomains?.has('settings')) {
      runtime.workerPermissions.confirm(permissions)
    }
    if (selective.replacedAutomationRuns !== undefined) {
      automationRunsChanges.acknowledgeReplace(
        selective.replacedAutomationRuns,
        runtime.state.automationRuns
      )
    }
    changes.clearDomains()
    changes.recordSavedStateHash(null)
    runtime.protectedSecrets.commitRetentionUpdates(selective.protectedSecretUpdates)
    changes.recordSaved(opts.expectedGeneration ?? changes.generation, committedDomains)
    if (!isCurrent || isCurrent()) {
      saveTimer.settle()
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
    runtime.workerPermissions.confirm(permissions)
    changes.clearDomains()
    automationRunsChanges.acknowledgeReplace(currentRuns, runtime.state.automationRuns)
    changes.recordSaved(opts.expectedGeneration ?? changes.generation, null)
    return true
  }
  try {
    if (built.domains && authority.writeCompleteSerializedDomains) {
      authority.writeCompleteSerializedDomains(built.domains)
    } else {
      authority.writeSerializedState(built.payload)
    }
  } catch (error) {
    automationRunsChanges.markReplace()
    throw error
  }
  runtime.workerPermissions.confirm(permissions)
  changes.clearDomains()
  automationRunsChanges.acknowledgeReplace(currentRuns, runtime.state.automationRuns)
  if (!isCurrent || isCurrent()) {
    changes.recordSavedStateHash(stateHash)
    runtime.protectedSecrets.commitRetentionUpdates(protectedSecretUpdates)
    saveTimer.settle()
  } else {
    changes.recordSavedStateHash(null)
  }
  changes.recordSaved(opts.expectedGeneration ?? changes.generation, null)
  authority.scheduleBackup?.()
  return true
}
