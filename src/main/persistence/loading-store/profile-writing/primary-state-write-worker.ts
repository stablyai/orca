import type { AsyncProfileStateAuthority } from './profile-state-authority'
import type {
  PrimaryStateWriteOperationsContext,
  WriteToDiskAsyncOptions
} from './primary-state-write-context'
import { writeToDiskSync } from './primary-state-write-sync'
import {
  markPrimaryStateWriteDurable,
  markSessionDomainsDurable,
  retireWorkerAuthorityForMissingBundle
} from './primary-state-write-runtime'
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
  authority.assertWritable()
  const generation = runtime.writeGeneration
  const dirtyDomains = runtime.dirtyProfileStateDomains
  let restoreToken: AutomationRunsRestoreToken = { kind: 'replace' }

  const restoreIntent = (indeterminate: boolean): void => {
    if (dirtyDomains === null) {
      runtime.dirtyProfileStateDomains = null
    } else if (runtime.dirtyProfileStateDomains !== null) {
      for (const domain of dirtyDomains) {
        runtime.dirtyProfileStateDomains.add(domain)
      }
    }
    runtime.automationRunsChanges.restore(restoreToken, runtime.state.automationRuns, indeterminate)
    if (
      restoreToken.kind === 'replace' ||
      (restoreToken.kind === 'patch' && restoreToken.hasChanges)
    ) {
      runtime.dirtyProfileStateDomains?.add('automationRuns')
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
      runtime.automationRunsChanges.acknowledgeReplace(
        prepared.replacedAutomationRunsRef,
        runtime.state.automationRuns
      )
    }
    runtime.protectedSecrets.commitRetentionUpdates(prepared.protectedSecretUpdates)
    runtime.lastWrittenStateHash =
      runtime.writeGeneration === generation ? prepared.stateHash : null
    markPrimaryStateWriteDurable(runtime, generation)
    markSessionDomainsDurable(runtime, prepared.isComplete ? null : dirtyDomains)
    if (runtime.writeGeneration === generation) {
      if (runtime.writeTimer) {
        clearTimeout(runtime.writeTimer)
        runtime.writeTimer = null
      }
      runtime.writeTimerKind = null
      runtime.firstPendingSaveAt = null
    }
  } catch (error) {
    if (allowAutomationRunsPatch && isAutomationRunsPatchFallbackError(error)) {
      restoreIntent(false)
      runtime.automationRunsChanges.markReplace()
      runtime.dirtyProfileStateDomains?.add('automationRuns')
      // Edits made during the failed write join the retry, so seal their secrets first.
      if (!mayCaptureState(runtime) || !(await sealProtectedSecretsBeforeCapture(context))) {
        return false
      }
      return writeProfileStateInWorker(context, authority, wholeSessions, false)
    }
    if (isMissingWorkerBundleError(error) && authority.retireToSyncAuthority) {
      restoreIntent(false)
      runtime.automationRunsChanges.markReplace()
      serialization.sessionSaveBaseline.clear()
      if (!(await retireWorkerAuthorityForMissingBundle(runtime, authority))) {
        return false
      }
      if (runtime.writeGeneration !== generation) {
        try {
          if (!(await sealProtectedSecretsBeforeCapture(context))) {
            if (runtime.writesFrozen) {
              runtime.profileStateAuthority?.close?.()
            }
            return false
          }
        } catch (sealError) {
          if (runtime.writesFrozen || runtime.fatalMutationError) {
            runtime.profileStateAuthority?.close?.()
          }
          throw sealError
        }
      }
      return writeToDiskSync(context, { expectedGeneration: runtime.writeGeneration })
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
  runtime.dirtyProfileStateDomains = new Set()
  onRestoreToken(capturedRuns.kind === 'patch' ? capturedRuns : { kind: 'replace' })
  return beginWrite(
    authority,
    serialization,
    dirtyDomains,
    capturedRuns,
    runtime.lastWrittenStateHash,
    () => runtime.writeGeneration === generation,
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
export async function writeProfileStateInWorkerWithSealing(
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
      serialization.protectedPlaintexts(runtime.dirtyProfileStateDomains)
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
  if (runtime.fatalMutationError) {
    throw runtime.fatalMutationError
  }
  return !runtime.writesFrozen
}

/** wholeSessions re-serializes session entries instead of patching from the acknowledged baseline. */
export async function writePrimaryStateToDiskAsync(
  context: PrimaryStateWriteOperationsContext,
  options: WriteToDiskAsyncOptions = {}
): Promise<boolean> {
  const { wholeSessions = false } = options
  const { runtime } = context
  if (!mayCaptureState(runtime)) {
    return false
  }
  const gen = runtime.writeGeneration
  if (runtime.profileStateAuthority?.asynchronous) {
    return writeProfileStateInWorkerWithSealing(
      context,
      runtime.profileStateAuthority,
      wholeSessions
    )
  }
  return writeToDiskSync(context, { expectedGeneration: gen })
}
