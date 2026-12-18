// Reconcile interrupted transactions to the recorded slot and state; retain the fence whenever ownership remains unproven.
import type { ServeReadiness } from '../../server/serve-readiness'
import {
  planTopodTransactionRecovery,
  type TopodActivationTransaction
} from './topod-activation-transaction'
import { readTopodActivationTransaction } from './topod-activation-transaction-store'
import {
  readTopodActivationRecord,
  writeTopodActivationRecord
} from './topod-activation-record-store'
import {
  topodActivationFenceExists,
  withStaleTopodActivationRecoveryLock
} from './topod-activation-lock'
import { RemoteInstallLockBusyError } from '../install/remote-install-lock'
import {
  dataRootOwnerAdmission,
  ensureTopodSlotServing,
  topodSlotDir,
  resolveTopodSlotIdentity
} from './topod-recovery-slot'
import { reconcileTopodDecommission } from '../lifecycle/topod-decommission-recovery'
import { recoverFencedTopodStop } from '../lifecycle/topod-decommission-stop'
import {
  recoverTopodIncumbent,
  type TopodIncumbentRecoveryOptions
} from './topod-incumbent-recovery'
import type { TopodManagedRefusal } from '../../../shared/remote-runtime/topod-lifecycle/topod-managed-runtime'
import { resumeInterruptedTopodCandidate } from './topod-interrupted-candidate-resume'
import { errorMessage } from '../../../shared/errors/error-message'
import { isTopodLaunchFailure } from './topod-launch-failure'
import {
  clearTopodActivationFailure,
  lastTopodActivationFailure,
  topodActivationHostKey
} from './topod-activation-failure-note'
import {
  describeTopodLaunchBlocked,
  TOPOD_RECOVERY_LAUNCH_BLOCKED_CODE,
  endTopodLaunchBlockStreak,
  retryTopodLaunchBlock,
  topodLaunchBlockedReason
} from './topod-launch-blocked'

export type TopodActivationRecoveryResult =
  | { outcome: 'none' }
  | { outcome: 'pending'; code: string; reason: string }
  | {
      outcome: 'recovered'
      resolution: 'committed' | 'restored-incumbent'
      activeVersion: string | null
      readiness: ServeReadiness | null
    }
  /** A launch failure behind an unverifiable refusal still ended a run. */
  | (TopodManagedRefusal & { launchFailure?: Error })

type TopodActivationRecoveryOptions = TopodIncumbentRecoveryOptions

export const TOPOD_RECOVERY_UNVERIFIABLE_CODE = 'topod_recovery_unverifiable'

/** Both pre-fence answers, read moments ago on this connect; they only skip the same two reads. */
export type TopodActivationIdlePreRead = { transactionAbsent: boolean; fenceOpen: boolean }

export async function recoverInterruptedTopodActivation(
  options: TopodActivationRecoveryOptions,
  preRead?: TopodActivationIdlePreRead
): Promise<TopodActivationRecoveryResult> {
  const result = await recoverOnce(options, preRead)
  // Pending and other unverifiable answers leave the host as fenced as before, so they keep the count.
  if (result.outcome === 'none' || result.outcome === 'recovered') {
    endTopodLaunchBlockStreak(launchBlockStreakKey(options))
  }
  return result
}

/** A host that can't name itself still gets a bounded streak, keyed by its remote home. */
function launchBlockStreakKey(options: TopodActivationRecoveryOptions): string {
  return topodActivationHostKey(options) ?? `unnamed\0${options.remoteHome}`
}

async function recoverOnce(
  options: TopodActivationRecoveryOptions,
  preRead?: TopodActivationIdlePreRead
): Promise<TopodActivationRecoveryResult> {
  if (preRead?.transactionAbsent && preRead.fenceOpen) {
    return { outcome: 'none' }
  }
  try {
    if (
      !(await readTopodActivationTransaction(options)) &&
      !(await topodActivationFenceExists(options))
    ) {
      return { outcome: 'none' }
    }
    return await withStaleTopodActivationRecoveryLock(options, async (lock) => {
      const transaction = await readTopodActivationTransaction(options)
      if (!transaction) {
        // Interrupted release can remove the journal before the fence; finishing release is enough.
        return { outcome: 'none' }
      }
      const result = await reconcileTopodTransaction(options, transaction)
      if (result.outcome !== 'recovered') {
        lock.retain()
      } else {
        clearTopodActivationFailure(options)
      }
      return result
    })
  } catch (error) {
    if (error instanceof RemoteInstallLockBusyError) {
      // The fence may be the one this desktop's failed run left: its cause is the real error.
      const lastFailure = lastTopodActivationFailure(options)
      const failed = lastFailure
        ? `The last activation from this desktop failed: ${lastFailure} `
        : ''
      return {
        outcome: 'pending',
        code: 'topod_recovery_transaction_still_fresh',
        reason: `The activation fence is held by a run that may still be working. ${failed}Retry after the install lock recovery window.`
      }
    }
    const blocked = topodLaunchBlockedReason(error)
    if (blocked !== null) {
      // Retried unverifiable work would hit the same refusal on every connect; surface a lasting one,
      // and a self-clearing one once it repeats, so no caller retries it silently without end.
      const retry = retryTopodLaunchBlock(launchBlockStreakKey(options), blocked)
      return {
        outcome: 'refused',
        verdict: 'unverifiable',
        code: retry ? TOPOD_RECOVERY_UNVERIFIABLE_CODE : TOPOD_RECOVERY_LAUNCH_BLOCKED_CODE,
        reason: describeTopodLaunchBlocked(blocked, retry)
      }
    }
    return {
      outcome: 'refused',
      verdict: 'unverifiable',
      code: TOPOD_RECOVERY_UNVERIFIABLE_CODE,
      reason:
        `The interrupted activation could not be reconciled safely: ${errorMessage(error)} ` +
        'The host remains fenced.',
      ...(isTopodLaunchFailure(error) ? { launchFailure: error } : {})
    }
  }
}

/** Requires a held fence; unverifiable steps throw to preserve it. */
async function reconcileTopodTransaction(
  options: TopodActivationRecoveryOptions,
  transaction: TopodActivationTransaction
): Promise<TopodActivationRecoveryResult> {
  // Whatever the journal decides next, the child of the lost supervisor must not keep the profile.
  const candidateStop =
    transaction.operation === 'activate' && transaction.candidateProcess
      ? await options.stopForegroundCandidate?.(transaction.candidateProcess)
      : undefined
  const plan = planTopodTransactionRecovery(transaction, await readTopodActivationRecord(options))
  if (plan.action === 'refuse') {
    return { outcome: 'refused', verdict: 'unverifiable', code: plan.code, reason: plan.reason }
  }
  if (plan.action === 'undo' && transaction.operation === 'rollback' && transaction.stopRequest) {
    const stop = await recoverFencedTopodStop(options, transaction.stopRequest)
    if (stop.state === 'unsettled') {
      return {
        outcome: 'refused',
        verdict: stop.verdict,
        code: 'topod_recovery_rollback_stop_unsettled',
        reason: stop.reason
      }
    }
    // Recovery resumes the incumbent without applying the older snapshot.
    if (options.skipIncumbentLaunch) {
      return {
        outcome: 'recovered',
        resolution: 'restored-incumbent',
        activeVersion: transaction.incumbentVersion,
        readiness: null
      }
    }
    return reconcileTopodDecommission(options, {
      action: 'keep-serving',
      version: transaction.incumbentVersion
    })
  }
  if (
    plan.action === 'confirm-decommissioned' ||
    plan.action === 'resume-stop' ||
    plan.action === 'keep-serving'
  ) {
    return reconcileTopodDecommission(options, plan)
  }
  if (plan.action === 'stabilize-committed' || plan.action === 'finish-commit') {
    const activeVersion = plan.action === 'finish-commit' ? plan.record.active : plan.activeVersion
    if (!activeVersion) {
      throw new Error('The committed activation record has no active version.')
    }
    if (candidateStop && candidateStop !== 'exited') {
      // The undo path proves ownership when it quiesces; a committed slot must not be started on less.
      const owner = await dataRootOwnerAdmission(options, topodSlotDir(options, activeVersion))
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
    if (plan.action === 'finish-commit') {
      await writeTopodActivationRecord(options, plan.record)
    }
    return {
      outcome: 'recovered',
      resolution: 'committed',
      activeVersion,
      readiness: options.skipIncumbentLaunch
        ? null
        : await ensureTopodSlotServing(
            options,
            await resolveTopodSlotIdentity(options, activeVersion)
          )
    }
  }
  let launchFailure: Error | undefined
  if (
    !options.skipIncumbentLaunch &&
    transaction.operation === 'activate' &&
    plan.launchedVersion
  ) {
    const readiness = await resumeInterruptedTopodCandidate(options, transaction)
    if (readiness && 'outcome' in readiness) {
      return readiness
    }
    if (readiness && 'launchFailure' in readiness) {
      launchFailure = readiness.launchFailure
    } else if (readiness) {
      return {
        outcome: 'recovered',
        resolution: 'committed',
        activeVersion: transaction.candidateVersion,
        readiness
      }
    }
  }
  const fallbackIncumbent = await options.fallbackIncumbent?.(transaction.recordBefore)
  const recovery = await recoverTopodIncumbent(options, {
    transactionStartedAt: transaction.startedAt,
    launchedVersion: plan.launchedVersion,
    incumbent:
      fallbackIncumbent ??
      (plan.activeVersion ? await resolveTopodSlotIdentity(options, plan.activeVersion) : null),
    restoreState: plan.restoreState,
    launchedFromState: plan.launchedFromState,
    candidateProcess:
      transaction.operation === 'activate' ? transaction.candidateProcess : undefined
  })
  return recovery.outcome === 'refused'
    ? { ...recovery, ...(launchFailure ? { launchFailure } : {}) }
    : {
        outcome: 'recovered',
        resolution: 'restored-incumbent',
        activeVersion: fallbackIncumbent ? null : plan.activeVersion,
        readiness: recovery.readiness
      }
}
