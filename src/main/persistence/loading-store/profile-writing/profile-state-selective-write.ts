import type { ProtectedSecretRetentionUpdate } from '../../../credentials/protected-secret-persistence'
import type {
  ProfileStateAuthority,
  ProfileStateDomainReplacement,
  ProfileStatePersistenceAuthority
} from './profile-state-authority'
import type { StateSerializationSecretHandlingOperations } from './state-serialization-secret-handling'
import type { AutomationRun } from '../../../../shared/automations/history/automation-run'
import type { AutomationRunsPatchInput } from '../../profile-state/automation-runs/profile-state-automation-runs-model'
import type { ProfileStateDomainPatch } from '../../profile-state/documents/profile-state-domain-patches'
import type { WorkspaceSessionSaveCandidate } from './workspace-session-save-baseline'
import type { CapturedAutomationRunsWrite } from '../automation-state/automation-runs-change-tracker'

export type SelectiveProfileStateWriteResult = {
  handled: boolean
  aborted: boolean
  replacedAutomationRuns?: readonly AutomationRun[]
  protectedSecretUpdates: ProtectedSecretRetentionUpdate[]
}

export type PreparedSelectiveProfileStateWrite = {
  replacements: ProfileStateDomainReplacement[]
  patches: ProfileStateDomainPatch[]
  sessionCandidates: WorkspaceSessionSaveCandidate[]
  automationRuns: readonly AutomationRun[] | undefined
  automationRunsPatch: AutomationRunsPatchInput | undefined
  protectedSecretUpdates: ProtectedSecretRetentionUpdate[]
}

export function writeSelectiveProfileState(
  authority: ProfileStateAuthority | undefined,
  serialization: StateSerializationSecretHandlingOperations,
  dirtyDomains: Set<string> | null,
  automationRunsWrite: CapturedAutomationRunsWrite | undefined,
  isCurrent?: () => boolean
): SelectiveProfileStateWriteResult {
  const prepared = prepareSelectiveProfileStateWrite(
    authority,
    serialization,
    dirtyDomains,
    automationRunsWrite
  )
  if (!prepared) {
    return {
      handled: false,
      aborted: false,
      protectedSecretUpdates: []
    }
  }
  if (isCurrent && !isCurrent()) {
    return {
      handled: true,
      aborted: true,
      protectedSecretUpdates: []
    }
  }
  if (prepared.automationRunsPatch !== undefined) {
    authority?.writeAutomationRunsPatch?.(prepared.replacements, prepared.automationRunsPatch)
  } else if (prepared.automationRuns !== undefined) {
    authority?.writeSerializedAutomationRuns?.(prepared.replacements, prepared.automationRuns)
  } else if (prepared.replacements.length === 0) {
    authority?.assertCurrentRevision?.()
  } else {
    authority?.writeSerializedDomains?.(prepared.replacements)
  }
  dirtyDomains?.clear()
  return {
    handled: true,
    aborted: false,
    replacedAutomationRuns: prepared.automationRuns,
    protectedSecretUpdates: prepared.protectedSecretUpdates
  }
}

export function prepareSelectiveProfileStateWrite(
  authority: ProfileStatePersistenceAuthority | undefined,
  serialization: StateSerializationSecretHandlingOperations,
  dirtyDomains: ReadonlySet<string> | null,
  automationRunsWrite: CapturedAutomationRunsWrite | undefined,
  patchSessions = false
): PreparedSelectiveProfileStateWrite | undefined {
  if (
    !authority ||
    dirtyDomains === null ||
    dirtyDomains.size === 0 ||
    !authority.writeSerializedDomains
  ) {
    return undefined
  }
  const automationRunsDirty = dirtyDomains.has('automationRuns')
  const useAutomationPatch =
    automationRunsWrite?.kind === 'patch' &&
    authority.writeAutomationRunsPatch !== undefined &&
    (automationRunsDirty || automationRunsWrite.hasChanges)
  const useAutomationReplace =
    !useAutomationPatch &&
    automationRunsDirty &&
    automationRunsWrite?.kind === 'replace' &&
    authority.writeSerializedAutomationRuns !== undefined
  const excludeAutomationRuns = useAutomationPatch || useAutomationReplace
  const serializableDomains = excludeAutomationRuns
    ? new Set([...dirtyDomains].filter((domain) => domain !== 'automationRuns'))
    : dirtyDomains
  // Run-row deltas and split-domain patches travel together in one atomic worker command.
  const built = serialization.buildStateDomainsToSave(
    serializableDomains,
    patchSessions ? 'patch' : undefined
  )
  if (built === undefined) {
    return undefined
  }
  const { replacements, patches, sessionCandidates, protectedSecretUpdates } = built
  return {
    replacements,
    patches,
    sessionCandidates,
    automationRuns: useAutomationReplace ? automationRunsWrite.runs : undefined,
    automationRunsPatch:
      useAutomationPatch && automationRunsWrite.hasChanges ? automationRunsWrite.patch : undefined,
    protectedSecretUpdates
  }
}
