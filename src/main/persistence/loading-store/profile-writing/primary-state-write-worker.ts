import { recordProfileStateWriteRefusal } from '../../profile-state/writer/profile-state-writer-diagnostics'
import { noteProfileSaveFailure } from './profile-save-stuck-report'
import type { AsyncProfileStateAuthority } from './profile-state-authority'
import type { PrimaryStateWriteOperationsContext } from './primary-state-write-context'
import { writeSnapshotSync } from './primary-state-write-sync'
import { retireWorkerAuthorityForMissingBundle } from './primary-state-write-runtime'
import { prepareSelectiveProfileStateWrite } from './profile-state-selective-write'
import type {
  AutomationRunsRestoreToken,
  CapturedAutomationRunsWrite
} from '../automation-state/automation-runs-change-tracker'
import { isAutomationRunsPatchFallbackError } from '../../profile-state/automation-runs/profile-state-automation-runs-patch-codec'
import {
  isMissingWorkerBundleError,
  profileStateWriterFailureOutcome
} from '../../profile-state/writer/profile-state-writer-errors'

// Capture intent now; edits made while this operation waits belong to the next write.
export async function writeProfileStateInWorker(
  context: PrimaryStateWriteOperationsContext,
  authority: AsyncProfileStateAuthority,
  wholeSessions = false,
  allowAutomationRunsPatch = !wholeSessions
): Promise<boolean> {
  const { runtime, serialization } = context
  const { automationRunsChanges, changes } = runtime
  authority.assertWritable()
  const { generation, dirtyDomains } = changes
  let restoreToken: AutomationRunsRestoreToken = { kind: 'replace' }

  const restoreIntent = (indeterminate: boolean): void => {
    changes.returnDomains(dirtyDomains)
    automationRunsChanges.restore(restoreToken, runtime.state.automationRuns, indeterminate)
    if (
      restoreToken.kind === 'replace' ||
      (restoreToken.kind === 'patch' && restoreToken.hasChanges)
    ) {
      changes.markDomains('automationRuns')
    }
  }

  try {
    const prepared = startWorkerWrite(
      context,
      authority,
      generation,
      dirtyDomains,
      wholeSessions,
      allowAutomationRunsPatch,
      (token) => {
        restoreToken = token
      }
    )
    if (!prepared) {
      restoreIntent(false)
      return false
    }
    await prepared.completion
    if (prepared.replacedAutomationRunsRef !== undefined) {
      automationRunsChanges.acknowledgeReplace(
        prepared.replacedAutomationRunsRef,
        runtime.state.automationRuns
      )
    }
    runtime.protectedSecrets.commitRetentionUpdates(prepared.protectedSecretUpdates)
    changes.recordSavedStateHash(changes.generation === generation ? prepared.stateHash : null)
    changes.recordSaved(generation, prepared.isComplete ? null : dirtyDomains)
    if (changes.generation === generation) {
      runtime.saveTimer.settle()
    }
  } catch (error) {
    if (allowAutomationRunsPatch && isAutomationRunsPatchFallbackError(error)) {
      restoreIntent(false)
      automationRunsChanges.markReplace()
      changes.markDomains('automationRuns')
      // Edits made during the failed write join the retry, so seal their secrets first.
      if (!mayCaptureState(runtime) || !(await sealProtectedSecretsBeforeCapture(context))) {
        return false
      }
      return writeProfileStateInWorker(context, authority, wholeSessions, false)
    }
    if (isMissingWorkerBundleError(error) && authority.retireToSyncAuthority) {
      restoreIntent(false)
      automationRunsChanges.markReplace()
      serialization.sessionSaveBaseline.clear()
      if (!(await retireWorkerAuthorityForMissingBundle(runtime, authority))) {
        return false
      }
      if (changes.generation !== generation) {
        try {
          if (!(await sealProtectedSecretsBeforeCapture(context))) {
            if (runtime.admission.writesFrozen) {
              runtime.profileStateAuthority?.close?.()
            }
            return false
          }
        } catch (sealError) {
          if (runtime.admission.writesFrozen || runtime.admission.fatalError) {
            runtime.profileStateAuthority?.close?.()
          }
          throw sealError
        }
      }
      return writeSnapshotSync(context, { expectedGeneration: changes.generation })
    }
    restoreIntent(profileStateWriterFailureOutcome(error) === 'indeterminate')
    // A failed or indeterminate write leaves the writer's session copy unknown.
    serialization.sessionSaveBaseline.clear()
    throw error
  }
  try {
    authority.scheduleBackup?.()
  } catch (error) {
    console.error('[persistence] Failed to schedule profile state backup:', error)
  }
  return true
}

/** Synchronous capture scope so `runtime.state.automationRuns` is never retained across awaits. */
function startWorkerWrite(
  context: PrimaryStateWriteOperationsContext,
  authority: AsyncProfileStateAuthority,
  generation: number,
  dirtyDomains: ReadonlySet<string> | null,
  wholeSessions: boolean,
  allowAutomationRunsPatch: boolean,
  onRestoreToken: (token: AutomationRunsRestoreToken) => void
) {
  const { runtime, serialization } = context
  const currentRuns = runtime.state.automationRuns
  let capturedRuns: CapturedAutomationRunsWrite
  if (allowAutomationRunsPatch) {
    capturedRuns = runtime.automationRunsChanges.capture(currentRuns)
  } else {
    runtime.automationRunsChanges.markReplace()
    capturedRuns = { kind: 'replace', runs: currentRuns }
  }
  runtime.changes.clearDomains()
  onRestoreToken(capturedRuns.kind === 'patch' ? capturedRuns : { kind: 'replace' })
  return beginWrite(
    authority,
    serialization,
    dirtyDomains,
    capturedRuns,
    runtime.changes.savedStateHash,
    () => runtime.changes.generation === generation,
    wholeSessions
  )
}

/** Drop copied payloads before acknowledgement; retain commit bookkeeping only. */
function beginWrite(
  authority: AsyncProfileStateAuthority,
  serialization: PrimaryStateWriteOperationsContext['serialization'],
  dirtyDomains: ReadonlySet<string> | null,
  automationRuns: CapturedAutomationRunsWrite,
  lastWrittenStateHash: string | null,
  isCurrent: () => boolean,
  wholeSessions: boolean
) {
  const baseline = serialization.sessionSaveBaseline
  const selective = prepareSelectiveProfileStateWrite(
    authority,
    serialization,
    dirtyDomains,
    automationRuns,
    true
  )
  if (selective) {
    if (!isCurrent()) {
      return undefined
    }
    const { replacements, patches, sessionCandidates } = selective
    const written =
      selective.automationRunsPatch !== undefined
        ? authority.writeAutomationRunsPatch(replacements, selective.automationRunsPatch, patches)
        : selective.automationRuns !== undefined
          ? authority.writeSerializedAutomationRuns(replacements, selective.automationRuns, patches)
          : replacements.length === 0 && patches.length === 0
            ? // Dirty domains match what the writer already holds; still fence the revision.
              authority.assertCurrentRevision()
            : authority.writeSerializedDomains(replacements, patches)
    return {
      completion: written.then(() => baseline.acknowledge(sessionCandidates)),
      isComplete: false,
      stateHash: null,
      replacedAutomationRunsRef:
        selective.automationRuns !== undefined ? new WeakRef(selective.automationRuns) : undefined,
      protectedSecretUpdates: selective.protectedSecretUpdates
    }
  }
  // Session and tracked automation-run domains travel as keyed patches unless a replacement is required.
  const omitAutomationRuns = automationRuns.kind === 'patch'
  const complete = serialization.buildStateToSave(
    true,
    wholeSessions ? 'whole' : 'patch',
    omitAutomationRuns
  )
  if (!isCurrent()) {
    return undefined
  }
  if (!complete.domains) {
    // A whole-document payload replaces the session without recording the writer's copy.
    baseline.clear()
  }
  const { patches = [], sessionCandidates = [] } = complete
  const automationRunsPatch =
    complete.domains && automationRuns.kind === 'patch' ? automationRuns.patch : undefined
  const hasAutomationRunsChanges = automationRuns.kind === 'patch' && automationRuns.hasChanges
  const unchanged =
    !omitAutomationRuns &&
    complete.stateHash === lastWrittenStateHash &&
    patches.every(({ operations }) => operations.length === 0) &&
    !hasAutomationRunsChanges
  const written = unchanged
    ? authority.assertCurrentRevision()
    : complete.domains
      ? authority.writeCompleteSerializedDomains(complete.domains, patches, automationRunsPatch)
      : authority.writeSerializedState(complete.payload)
  return {
    completion: written.then(() => baseline.acknowledge(sessionCandidates)),
    isComplete: true,
    stateHash: omitAutomationRuns ? null : complete.stateHash,
    replacedAutomationRunsRef:
      automationRuns.kind === 'replace' ? new WeakRef(automationRuns.runs) : undefined,
    protectedSecretUpdates: unchanged ? [] : complete.protectedSecretUpdates
  }
}

// A secret edited while its seal ran is sealed again; past the bound, capture seals as it always has.
const SEAL_AHEAD_ROUNDS = 3

/** Seal secrets, write in the worker, and forget failed seals. */
async function writeProfileStateInWorkerWithSealing(
  context: PrimaryStateWriteOperationsContext,
  authority: AsyncProfileStateAuthority,
  wholeSessions: boolean
): Promise<boolean> {
  const { runtime } = context
  try {
    if (!(await sealProtectedSecretsBeforeCapture(context))) {
      return false
    }
    return await writeProfileStateInWorker(context, authority, wholeSessions)
  } finally {
    // A failure belongs to this save only; exports and later saves seal it afresh.
    runtime.protectedSecrets.forgetFailedSeals()
  }
}

/** Seal changed secrets before capture so the snapshot never seals synchronously or misses a seal. */
async function sealProtectedSecretsBeforeCapture(
  context: PrimaryStateWriteOperationsContext
): Promise<boolean> {
  const { runtime, serialization } = context
  for (let round = 0; round < SEAL_AHEAD_ROUNDS; round++) {
    const sealing = runtime.protectedSecrets.sealAhead(
      serialization.protectedPlaintexts(runtime.changes.dirtyDomains)
    )
    if (!sealing) {
      return true
    }
    await sealing
    if (!mayCaptureState(runtime)) {
      return false
    }
  }
  return true
}

/** A mutation that threw leaves partial edits in memory; no later capture may save them. */
function mayCaptureState(runtime: PrimaryStateWriteOperationsContext['runtime']): boolean {
  runtime.admission.assertNoFatalError()
  return !runtime.admission.writesFrozen
}

/** wholeSessions re-serializes session entries instead of patching from the acknowledged baseline. */
export async function writePrimaryStateToDiskAsync(
  context: PrimaryStateWriteOperationsContext,
  { wholeSessions = false }: { wholeSessions?: boolean } = {}
): Promise<boolean> {
  const { runtime } = context
  if (!mayCaptureState(runtime)) {
    return false
  }
  try {
    return await (runtime.profileStateAuthority?.asynchronous
      ? writeProfileStateInWorkerWithSealing(context, runtime.profileStateAuthority, wholeSessions)
      : writeSnapshotSync(context, { expectedGeneration: runtime.changes.generation }))
  } catch (error) {
    recordProfileStateWriteRefusal(error)
    runtime.changes.lastSaveFailed = true
    noteProfileSaveFailure(runtime, error)
    throw error
  }
}
