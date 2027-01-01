// Reconcile interrupted transactions to the recorded slot and state; retain the fence whenever ownership remains unproven.
import type { ServeReadiness } from '../../server/serve-readiness'
import {
  orcadActivationTransactionRoot,
  planOrcadTransactionRecovery,
  type OrcadActivateTransaction,
  type OrcadActivationTransaction
} from './orcad-activation-transaction'
import { readOrcadActivationTransaction } from './orcad-activation-transaction-store'
import {
  readOrcadActivationRecord,
  writeOrcadActivationRecord
} from './orcad-activation-record-store'
import {
  orcadActivationFenceExists,
  withStaleOrcadActivationRecoveryLock
} from './orcad-activation-lock'
import { RemoteInstallLockBusyError } from '../install/install-lock/remote-install-lock'
import {
  dataRootOwnerAdmission,
  ensureOrcadSlotServing,
  orcadSlotDir,
  resolveOrcadSlotIdentity
} from './orcad-recovery-slot'
import { reconcileOrcadDecommission } from '../lifecycle/orcad-decommission-recovery'
import { recoverFencedOrcadStop } from '../lifecycle/orcad-decommission-stop'
import {
  recoverOrcadIncumbent,
  type OrcadFailedStart,
  type OrcadIncumbentRecoveryOptions
} from './orcad-incumbent-recovery'
import type { OrcadManagedRefusal } from '#shared/remote-runtime/orcad-lifecycle/orcad-managed-runtime'
import type { OrcadManagedStopRequest } from '#shared/remote-runtime/orcad-lifecycle/orcad-stop-request'
import {
  resumeInterruptedOrcadCandidate,
  type OrcadCandidateStartFailure
} from './orcad-interrupted-candidate-resume'
import type { OrcadCandidateStop } from './orcad-foreground-candidate-process'
import type { OrcadActivationRecord } from './orcad-activation-record'
import { errorMessage } from '#shared/errors/error-message'
import { noteOrcadFailedStart } from './orcad-failed-starts'
import { isOrcadLaunchFailure } from './orcad-launch-failure'
import { asQuotedError } from './orcad-quoted-error'
import { noteOrcadBunFailure } from './orcad-runtime-fallback-store'
import {
  clearOrcadActivationFailure,
  lastOrcadActivationFailure
} from './orcad-activation-failure-note'
import {
  ORCAD_RECOVERY_LAUNCH_BLOCKED_CODE,
  endOrcadLaunchBlockStreak,
  OrcadLaunchBlockedError,
  orcadLaunchBlockStreakKey,
  retryOrcadLaunchBlock,
  orcadLaunchBlockedReason
} from './orcad-launch-blocked'

export type OrcadActivationRecoveryResult =
  | { outcome: 'none' }
  | { outcome: 'pending'; code: string; reason: string }
  | {
      outcome: 'recovered'
      resolution: 'committed' | 'restored-incumbent'
      activeVersion: string | null
      readiness: ServeReadiness | null
    }
  /** A launch failure behind an unverifiable refusal still ended a run. */
  | (OrcadManagedRefusal & {
      launchFailure?: Error
      /** `reason` quotes this error. */
      quotedError?: Error
      /** The slot guard's refusal, so callers' retry ladders read its verdict instead of retrying it. */
      launchBlocked?: OrcadLaunchBlockedError
    })

type OrcadActivationRecoveryOptions = OrcadIncumbentRecoveryOptions

export const ORCAD_RECOVERY_UNVERIFIABLE_CODE = 'orcad_recovery_unverifiable'

/** Both pre-fence answers, read moments ago on this connect; they only skip the same two reads. */
type OrcadActivationIdlePreRead = { transactionAbsent: boolean; fenceOpen: boolean }

export async function recoverInterruptedOrcadActivation(
  options: OrcadActivationRecoveryOptions,
  preRead?: OrcadActivationIdlePreRead
): Promise<OrcadActivationRecoveryResult> {
  const result = await recoverOnce(options, preRead)
  // Only a finished recovery is a settled start. 'none' precedes every launch, so ending the streak
  // there would keep a refusal that never clears looking self-clearing forever; pending and other
  // unverifiable answers leave the host as fenced as before. A ready launch ends it on its own.
  if (result.outcome === 'recovered') {
    endOrcadLaunchBlockStreak(launchBlockStreakKey(options))
  }
  return result
}

/** The same streak the relaunch's own refusals count on (launchOrcadAndAwaitReadiness). */
function launchBlockStreakKey(options: OrcadActivationRecoveryOptions): string {
  return orcadLaunchBlockStreakKey(
    options.conn,
    orcadActivationTransactionRoot(options.host, options.remoteHome)
  )
}

async function recoverOnce(
  options: OrcadActivationRecoveryOptions,
  preRead?: OrcadActivationIdlePreRead
): Promise<OrcadActivationRecoveryResult> {
  if (preRead?.transactionAbsent && preRead.fenceOpen) {
    return { outcome: 'none' }
  }
  try {
    if (
      !(await readOrcadActivationTransaction(options)) &&
      !(await orcadActivationFenceExists(options))
    ) {
      return { outcome: 'none' }
    }
    return await withStaleOrcadActivationRecoveryLock(options, async (lock) => {
      const transaction = await readOrcadActivationTransaction(options)
      if (!transaction) {
        // Interrupted release can remove the journal before the fence; finishing release is enough.
        return { outcome: 'none' }
      }
      const result = await reconcileOrcadTransaction(options, transaction)
      if (result.outcome !== 'recovered') {
        lock.retain()
      } else {
        clearOrcadActivationFailure(options)
      }
      return result
    })
  } catch (error) {
    if (error instanceof RemoteInstallLockBusyError) {
      // The fence may be the one this desktop's failed run left: its cause is the real error.
      const lastFailure = lastOrcadActivationFailure(options)
      const failed = lastFailure
        ? `The last activation from this desktop failed: ${lastFailure} `
        : ''
      return {
        outcome: 'pending',
        code: 'orcad_recovery_transaction_still_fresh',
        reason: `The activation fence is held by a run that may still be working. ${failed}Retry after the install lock recovery window.`
      }
    }
    const blocked = orcadLaunchBlockedReason(error)
    if (blocked !== null) {
      // Retried unverifiable work would hit the same refusal on every connect; surface a lasting one,
      // and a self-clearing one once it repeats, so no caller retries it silently without end.
      // The relaunch already counted its refusal; a raw one (no such path today) counts here.
      const retry =
        error instanceof OrcadLaunchBlockedError
          ? error.retry
          : retryOrcadLaunchBlock(launchBlockStreakKey(options), blocked, options.host.os)
      const launchBlocked = new OrcadLaunchBlockedError(blocked, retry, {
        cause: error,
        context: 'recovery',
        os: options.host.os
      })
      return {
        outcome: 'refused',
        verdict: 'unverifiable',
        code: retry ? ORCAD_RECOVERY_UNVERIFIABLE_CODE : ORCAD_RECOVERY_LAUNCH_BLOCKED_CODE,
        reason: launchBlocked.message,
        launchBlocked
      }
    }
    return {
      outcome: 'refused',
      verdict: 'unverifiable',
      code: ORCAD_RECOVERY_UNVERIFIABLE_CODE,
      reason:
        `The interrupted activation could not be reconciled safely: ${errorMessage(error)} ` +
        'The host remains fenced.',
      ...asQuotedError(error),
      ...(isOrcadLaunchFailure(error) ? { launchFailure: error } : {})
    }
  }
}

/** Requires a held fence; unverifiable steps throw to preserve it. */
async function reconcileOrcadTransaction(
  options: OrcadActivationRecoveryOptions,
  transaction: OrcadActivationTransaction
): Promise<OrcadActivationRecoveryResult> {
  // Whatever the journal decides next, the child of the lost supervisor must not keep the profile.
  const candidateStop =
    transaction.operation === 'activate' && transaction.candidateProcess
      ? await options.stopForegroundCandidate?.(transaction.candidateProcess)
      : undefined
  const plan = planOrcadTransactionRecovery(transaction, await readOrcadActivationRecord(options))
  switch (plan.action) {
    case 'refuse':
      return { outcome: 'refused', verdict: 'unverifiable', code: plan.code, reason: plan.reason }
    case 'confirm-decommissioned':
    case 'resume-stop':
    case 'keep-serving':
      return reconcileOrcadDecommission(options, plan)
    case 'stabilize-committed':
      return serveCommittedSlot(options, { activeVersion: plan.activeVersion, candidateStop })
    case 'finish-commit':
      return serveCommittedSlot(options, {
        activeVersion: plan.record.active,
        unwrittenRecord: plan.record,
        candidateStop
      })
    case 'undo':
      return transaction.operation !== 'decommission' && transaction.stopRequest
        ? settleJournaledStop(options, transaction.operation, transaction.stopRequest)
        : undoTransaction(options, transaction, plan)
  }
}

/** The run ended while stopping the incumbent: settle that stop, then serve the incumbent again. */
async function settleJournaledStop(
  options: OrcadActivationRecoveryOptions,
  operation: 'activate' | 'rollback',
  stopRequest: OrcadManagedStopRequest
): Promise<OrcadActivationRecoveryResult> {
  const stop = await recoverFencedOrcadStop(options, stopRequest)
  if (stop.state === 'unsettled') {
    return {
      outcome: 'refused',
      verdict: stop.verdict,
      code:
        operation === 'rollback'
          ? 'orcad_recovery_rollback_stop_unsettled'
          : 'orcad_recovery_update_stop_unsettled',
      reason: stop.reason
    }
  }
  // Recovery resumes the incumbent without applying the older snapshot.
  if (options.skipIncumbentLaunch) {
    return {
      outcome: 'recovered',
      resolution: 'restored-incumbent',
      activeVersion: stopRequest.version,
      readiness: null
    }
  }
  return reconcileOrcadDecommission(options, {
    action: 'keep-serving',
    version: stopRequest.version
  })
}

/** The new slot already passed its start: write its record if that is still missing, and serve it. */
async function serveCommittedSlot(
  options: OrcadActivationRecoveryOptions,
  committed: {
    activeVersion: string | null
    unwrittenRecord?: OrcadActivationRecord
    candidateStop: OrcadCandidateStop | undefined
  }
): Promise<OrcadActivationRecoveryResult> {
  const { activeVersion, unwrittenRecord, candidateStop } = committed
  if (!activeVersion) {
    throw new Error('The committed activation record has no active version.')
  }
  if (candidateStop && candidateStop !== 'exited') {
    // The undo path proves ownership when it quiesces; a committed slot must not be started on less.
    const owner = await dataRootOwnerAdmission(options, orcadSlotDir(options, activeVersion))
    if (owner.decision !== 'proceed') {
      return {
        outcome: 'refused',
        verdict: 'unverifiable',
        code: owner.code,
        reason:
          `The committed server ${activeVersion} was not started: its journaled process could ` +
          `not be confirmed stopped (${candidateStop}) and the profile still has an owner. ${owner.reason}`
      }
    }
  }
  if (unwrittenRecord) {
    await writeOrcadActivationRecord(options, unwrittenRecord)
  }
  return {
    outcome: 'recovered',
    resolution: 'committed',
    activeVersion,
    readiness: options.skipIncumbentLaunch
      ? null
      : await ensureOrcadSlotServing(
          options,
          await resolveOrcadSlotIdentity(options, activeVersion)
        )
  }
}

/** Gives a launched candidate one more chance to serve; otherwise brings the previous build back. */
async function undoTransaction(
  options: OrcadActivationRecoveryOptions,
  transaction: OrcadActivationTransaction,
  plan: Extract<ReturnType<typeof planOrcadTransactionRecovery>, { action: 'undo' }>
): Promise<OrcadActivationRecoveryResult> {
  const activation = transaction.operation === 'activate' ? transaction : null
  const resumed =
    activation && plan.launchedVersion && !options.skipIncumbentLaunch
      ? await resumeInterruptedOrcadCandidate(options, activation)
      : null
  if (resumed && 'outcome' in resumed) {
    return resumed
  }
  if (activation && resumed && !('startFailed' in resumed)) {
    return {
      outcome: 'recovered',
      resolution: 'committed',
      activeVersion: activation.candidateVersion,
      readiness: resumed
    }
  }
  const startFailed = resumed && 'startFailed' in resumed ? resumed.startFailed : undefined
  const fallbackIncumbent = await options.fallbackIncumbent?.(transaction.recordBefore)
  const recovery = await recoverOrcadIncumbent(options, {
    transactionStartedAt: transaction.startedAt,
    launchedVersion: plan.launchedVersion,
    incumbent:
      fallbackIncumbent ??
      (plan.activeVersion ? await resolveOrcadSlotIdentity(options, plan.activeVersion) : null),
    restoreState: plan.restoreState,
    launchedFromState: plan.launchedFromState,
    candidateProcess: activation?.candidateProcess,
    failedStart:
      activation && startFailed ? failedCandidateStart(options, activation, startFailed) : undefined
  })
  if (recovery.outcome === 'refused') {
    const launchFailure = startFailed?.launchFailure
    return { ...recovery, ...(launchFailure ? { launchFailure } : {}) }
  }
  if (activation) {
    await options.onActivationUndone?.(activation)
  }
  if (plan.activeVersion && startFailed?.blamesBuild) {
    await noteOrcadFailedStart(options, {
      transactionId: transaction.transactionId,
      build: plan.launchedVersion ?? '',
      reason: startFailed.reason
    })
  }
  return {
    outcome: 'recovered',
    resolution: 'restored-incumbent',
    activeVersion: fallbackIncumbent ? null : plan.activeVersion,
    readiness: recovery.readiness
  }
}

function failedCandidateStart(
  options: OrcadActivationRecoveryOptions,
  activation: OrcadActivateTransaction,
  { reason, process, blamesBuild }: OrcadCandidateStartFailure['startFailed']
): OrcadFailedStart {
  return {
    // A foreground candidate's own supervisor stops it.
    process: activation.candidateProcess ? null : process,
    onStopped: async () => {
      if (blamesBuild) {
        await noteFailedStart(options, activation.candidateVersion, reason)
      }
    }
  }
}

/** A connect that starts the same Bun build again would wait out the same failure; a Node build has no record to keep. */
async function noteFailedStart(
  options: OrcadActivationRecoveryOptions,
  version: string,
  reason: string
): Promise<void> {
  const unsaved = (error: unknown): void =>
    console.warn('[orcad] Could not save the host runtime choice:', error)
  // The way back to the previous build must not depend on this record.
  await noteOrcadBunFailure(options, version, { kind: 'conclusive', reason }, unsaved).catch(
    unsaved
  )
}
