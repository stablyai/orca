/** Ends a cutover on one proven slot. */
import { join } from 'node:path'
import type { TopodPendingActivationIntent } from '../../../../shared/remote-runtime/serve-supervisor/topod-supervised-update-handoff'
import type { TopodActivationLockControl } from '../../../../main/managed-server/activation/topod-activation-lock'
import type {
  TopodActivationRecord,
  TopodBaseIdentity,
  TopodStateSnapshot
} from '../../../../main/managed-server/activation/topod-activation-record'
import type { TopodActivateTransaction } from '../../../../main/managed-server/activation/topod-activation-transaction'
import type {
  TopodSlotIdentity,
  TopodSlotOptions
} from '../../../../main/managed-server/activation/topod-recovery-slot'
import {
  putTransactionIncumbentBack,
  readRemoteTopodBuildHash,
  resolveTopodSlotIdentity,
  withActivatedVersion,
  withTopodActivationCandidateReady,
  writeTopodActivationRecord,
  writeTopodActivationTransaction
} from '../../../../main/managed-server/topod-serve-update-runtime'
import { baseOutranksActiveSlot, readBaseTarballManifest } from './serve-topod-slot-selection'
import { supervisedTopodRecoveryOptions } from './serve-topod-recovery-options'
import {
  clearTopodUpdateFailureNotice,
  writeTopodUpdateFailureNotice
} from './serve-topod-pending-intent'

/** Identifies the build to return to on rollback, matching boot selection when a newer base tarball outranks the record. */
export async function resolveCutoverIncumbent(options: {
  appRoot: string
  fromVersion: string
  recordBefore: TopodActivationRecord
  slotOpts: TopodSlotOptions
}): Promise<{
  incumbent: TopodSlotIdentity
  previousBase?: TopodBaseIdentity
  effectiveRecordBefore: TopodActivationRecord
}> {
  const { recordBefore, slotOpts } = options
  const base = await readBaseTarballManifest(options.appRoot)
  const incumbentIsBase = !recordBefore.active || baseOutranksActiveSlot(base, recordBefore)
  const recorded = incumbentIsBase ? base?.appVersion : recordBefore.activeAppVersion
  if (recorded !== options.fromVersion) {
    throw new Error(
      `server ${options.fromVersion} asked for the update, but the profile records ${recorded ?? 'no build'}.`
    )
  }
  if (!incumbentIsBase && recordBefore.active) {
    return {
      incumbent: await resolveTopodSlotIdentity(slotOpts, recordBefore.active),
      effectiveRecordBefore: recordBefore
    }
  }
  if (!base) {
    throw new Error('the base tarball manifest is missing.')
  }
  const remoteDir = join(options.appRoot, 'topod')
  const buildHash = await readRemoteTopodBuildHash(slotOpts, remoteDir)
  return {
    incumbent: { version: base.topodVersion, remoteDir, buildHash },
    previousBase: { topodVersion: base.topodVersion, buildHash },
    effectiveRecordBefore: { ...recordBefore, active: null, activeAppVersion: undefined }
  }
}

/** Journal first, then the record: a crash between the two is finished by recovery, never undone. */
export async function commitActivatedTopodSlot(options: {
  slotOpts: TopodSlotOptions
  userDataPath: string
  intent: TopodPendingActivationIntent
  recordBefore: TopodActivationRecord
  snapshot: TopodStateSnapshot | null
  transaction: TopodActivateTransaction
  /** The base build a first cutover replaces; boot rollback returns to it only against this identity. */
  previousBase: TopodBaseIdentity | undefined
}): Promise<void> {
  const now = new Date()
  const recordAfter = withActivatedVersion(
    options.recordBefore,
    options.intent.candidateVersion,
    options.snapshot,
    now,
    options.intent.candidateAppVersion,
    options.previousBase
  )
  await writeTopodActivationTransaction(
    options.slotOpts,
    withTopodActivationCandidateReady(options.transaction, recordAfter, now)
  )
  await writeTopodActivationRecord(options.slotOpts, recordAfter)
  // A notice from an earlier attempt at this version would contradict the commit.
  await clearTopodUpdateFailureNotice(options.userDataPath).catch(() => undefined)
}

/**
 * The candidate never committed, so the snapshot is put back over anything it wrote, under the
 * profile's exclusive admission. If another owner is live or the restore cannot be done, fence,
 * journal and snapshot stay and nothing is started.
 */
export async function settleUnactivatedTopodCandidate(options: {
  slotOpts: TopodSlotOptions
  userDataPath: string
  intent: TopodPendingActivationIntent
  transaction: TopodActivateTransaction
  incumbent: TopodSlotIdentity
  /** False while the candidate was never spawned, so there is no state to compare. */
  launched: boolean
  lock: TopodActivationLockControl
  why: string
}): Promise<{ restored: true } | { restored: false; reason: string }> {
  const { intent, transaction } = options
  const failure = await putTransactionIncumbentBack(
    supervisedTopodRecoveryOptions({ ...options.slotOpts, userDataPath: options.userDataPath }),
    options.lock,
    {
      transactionStartedAt: transaction.startedAt,
      launchedVersion: options.launched ? intent.candidateVersion : null,
      incumbent: options.incumbent,
      restoreState: options.launched ? transaction.snapshot : null,
      candidateProcess: transaction.candidateProcess
    },
    // This run saw only its own child exit; whether anything else owns the profile is probed afresh.
    false
  )
  const reason = failure
    ? `Update to ${intent.candidateAppVersion} failed (${options.why}) and candidate slot ` +
      `${intent.candidateVersion} is stopped, but the previous build was not restored: ${failure} ` +
      `The activation fence, journal and snapshot ${transaction.snapshot.dirName} are retained.`
    : `Update to ${intent.candidateAppVersion} failed and was rolled back to ${intent.fromVersion}: ${options.why}`
  await writeTopodUpdateFailureNotice(options.userDataPath, intent.candidateAppVersion, reason)
  return failure ? { restored: false, reason } : { restored: true }
}
