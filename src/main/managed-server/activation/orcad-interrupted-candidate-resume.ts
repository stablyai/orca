/** Resume through the original readiness gate before undoing: the candidate may already serve changed state, and stopping it could require operator consent before anything can serve again. */
import type { ServeReadiness } from '../../server/serve-readiness'
import { withActivatedVersion } from './orcad-activation-record'
import { writeOrcadActivationRecord } from './orcad-activation-record-store'
import type { OrcadActivateTransaction } from './orcad-activation-transaction'
import { writeOrcadActivationTransaction } from './orcad-activation-transaction-store'
import { withOrcadActivationCandidateReady } from './orcad-activation-transaction-transitions'
import { OrcadActiveReadinessError, OrcadLaunchReadinessError } from './orcad-active-readiness'
import { orcadLivenessProvenExited } from '../install/launch/orcad-remote-launch'
import {
  ORCAD_RECOVERY_CHANGED_STATE_CODE,
  type OrcadManagedRefusal
} from '#shared/remote-runtime/orcad-lifecycle/orcad-managed-runtime'
import {
  ensureOrcadSlotServing,
  orcadSlotDir,
  resolveOrcadSlotIdentity,
  slotLiveness,
  type OrcadSlotOptions
} from './orcad-recovery-slot'
import type { OrcadIncumbentRecoveryOptions } from './orcad-incumbent-recovery'
import { clearOrcadFailedStarts } from './orcad-failed-starts'
import { isOrcadLaunchFailure } from './orcad-launch-failure'
import { readOrcadSlotProcess, waitOutInterruptedStart } from './orcad-interrupted-start'
import type { OrcadSlotProcess } from '../install/launch/orcad-never-ready-process'
import { isWindowsRemoteHost } from '../../ssh/remote-host/ssh-remote-platform'

/** The candidate ran and did not pass its start; `process` is set while it may still run. */
export type OrcadCandidateStartFailure = {
  startFailed: {
    reason: string
    process: OrcadSlotProcess | null
    launchFailure?: Error
    /** False when the host named another cause, such as a data folder in use. */
    blamesBuild: boolean
  }
}

/** Under the held fence, return null (or how the candidate's start failed) for undo; a refusal leaves the host untouched for an operator. */
export async function resumeInterruptedOrcadCandidate(
  options: OrcadIncumbentRecoveryOptions,
  transaction: OrcadActivateTransaction
): Promise<ServeReadiness | OrcadManagedRefusal | OrcadCandidateStartFailure | null> {
  const snapshotState = transaction.snapshot.state
  const incumbent = transaction.recordBefore.active
  if (
    transaction.phase !== 'snapshot-captured' ||
    snapshotState === 'pending' ||
    // A serving incumbent holds the port and instance lock; undo keeps it.
    (incumbent !== null &&
      !orcadLivenessProvenExited(await slotLiveness(options, orcadSlotDir(options, incumbent))))
  ) {
    return null
  }
  const candidate = await resolveOrcadSlotIdentity(options, transaction.candidateVersion)
  const candidateLiveness = await slotLiveness(options, candidate.remoteDir)
  // Old journals lack candidate app version, so commit would drop downgrade protection; undo a possibly serving candidate only with consent.
  if (transaction.candidateAppVersion === undefined) {
    if (orcadLivenessProvenExited(candidateLiveness) || options.acceptChangedState) {
      return null
    }
    if (candidateLiveness === 'UNKNOWN') {
      throw new Error(`Could not tell whether orcad ${transaction.candidateVersion} is running.`)
    }
    return {
      outcome: 'refused',
      verdict: 'live',
      code: ORCAD_RECOVERY_CHANGED_STATE_CODE,
      reason:
        `An older Orca left version ${transaction.candidateVersion} running without finishing ` +
        'its update, and did not record which app started it, so it was neither committed nor ' +
        'stopped. Recover to stop it, restore the prelaunch snapshot and restart the previous ' +
        'build; what it changed is discarded.'
    }
  }
  // Undo must rule out an unprovable candidate before starting another slot.
  if (candidateLiveness === 'UNKNOWN') {
    return null
  }
  const watched =
    candidateLiveness === 'LIVE' && !isWindowsRemoteHost(options.host)
      ? await waitOutInterruptedStart(options, candidate.remoteDir, transaction.updatedAt)
      : null
  let readiness: ServeReadiness
  try {
    readiness = await ensureOrcadSlotServing(options, candidate)
  } catch (error) {
    // Only candidate evidence permits undo; unanswered hosts retain the fence.
    if (error instanceof OrcadActiveReadinessError && error.verdict !== 'unverifiable') {
      // Undo still follows; the failed candidate launch is a failed run all the same.
      const launchFailure = isOrcadLaunchFailure(error) ? { launchFailure: error } : {}
      const blamesBuild = !(error instanceof OrcadLaunchReadinessError && error.code)
      // A relaunch is a new process, which has just had its whole wait.
      const process =
        isOrcadLaunchFailure(error) && !isWindowsRemoteHost(options.host)
          ? await readOrcadSlotProcess(options, candidate.remoteDir)
          : watched
      return { startFailed: { reason: error.message, process, blamesBuild, ...launchFailure } }
    }
    throw error
  }
  await commitReadyOrcadCandidate(options, transaction, snapshotState)
  return readiness
}

/** Under the held fence, once the candidate is proven ready. */
export async function commitReadyOrcadCandidate(
  options: OrcadSlotOptions,
  transaction: OrcadActivateTransaction,
  snapshotState: 'captured' | 'empty'
): Promise<void> {
  const now = new Date()
  const recordAfter = withActivatedVersion(
    transaction.recordBefore,
    transaction.candidateVersion,
    snapshotState === 'captured'
      ? {
          dirName: transaction.snapshot.dirName,
          takenBeforeVersion: transaction.candidateVersion,
          readableByVersion: transaction.recordBefore.active,
          takenAt: transaction.startedAt
        }
      : null,
    now,
    transaction.candidateAppVersion ?? undefined
  )
  await writeOrcadActivationTransaction(
    options,
    withOrcadActivationCandidateReady(transaction, recordAfter, now)
  )
  await writeOrcadActivationRecord(options, recordAfter)
  await clearOrcadFailedStarts(options)
}
