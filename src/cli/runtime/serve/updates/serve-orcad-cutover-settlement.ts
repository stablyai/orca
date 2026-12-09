/** Ends a cutover on one proven slot. Collection is never run here: the generation that serves next owns it. */
import { join } from 'node:path'
import {
  compareAppVersions,
  isValidAppVersion
} from '../../../../shared/app-lifecycle/identity/app-version'
import type { OrcadPendingActivationIntent } from '../../../../shared/remote-runtime/serve-supervisor/orcad-supervised-update-handoff'
import type { OrcadActivationLockControl } from '../../../../main/managed-server/activation/orcad-activation-lock'
import type {
  OrcadActivationRecord,
  OrcadBaseIdentity,
  OrcadStateSnapshot
} from '../../../../main/managed-server/activation/orcad-activation-record'
import type { OrcadActivateTransaction } from '../../../../main/managed-server/activation/orcad-activation-transaction'
import type {
  OrcadSlotIdentity,
  OrcadSlotOptions
} from '../../../../main/managed-server/activation/orcad-recovery-slot'
import {
  putTransactionIncumbentBack,
  readRemoteOrcadBuildHash,
  resolveOrcadSlotIdentity,
  withActivatedVersion,
  withOrcadActivationCandidateReady,
  writeOrcadActivationRecord,
  writeOrcadActivationTransaction
} from '../../../../main/managed-server/orcad-serve-update-runtime'
import { readBaseTarballManifest } from './serve-orcad-slot-selection'
import { supervisedOrcadRecoveryOptions } from './serve-orcad-recovery-options'
import {
  clearOrcadUpdateFailureNotice,
  writeOrcadUpdateFailureNotice
} from './serve-orcad-pending-intent'

/** Identifies the build to return to on rollback, matching boot selection when a newer base tarball outranks the record. */
export async function resolveCutoverIncumbent(options: {
  appRoot: string
  fromVersion: string
  recordBefore: OrcadActivationRecord
  slotOpts: OrcadSlotOptions
}): Promise<{ incumbent: OrcadSlotIdentity; previousBase?: OrcadBaseIdentity }> {
  const { recordBefore, slotOpts } = options
  const base = await readBaseTarballManifest(options.appRoot)
  const newerBase =
    base !== null &&
    recordBefore.active !== null &&
    recordBefore.activeAppVersion !== undefined &&
    isValidAppVersion(recordBefore.activeAppVersion) &&
    isValidAppVersion(base.appVersion) &&
    compareAppVersions(recordBefore.activeAppVersion, base.appVersion) < 0
  const incumbentIsBase = !recordBefore.active || newerBase
  const recorded = incumbentIsBase ? base?.appVersion : recordBefore.activeAppVersion
  if (recorded !== options.fromVersion) {
    throw new Error(
      `server ${options.fromVersion} asked for the update, but the profile records ${recorded ?? 'no build'}.`
    )
  }
  if (!incumbentIsBase && recordBefore.active) {
    return { incumbent: await resolveOrcadSlotIdentity(slotOpts, recordBefore.active) }
  }
  if (!base) {
    throw new Error('the base tarball manifest is missing.')
  }
  const remoteDir = join(options.appRoot, 'orcad')
  const buildHash = await readRemoteOrcadBuildHash(slotOpts, remoteDir)
  return {
    incumbent: { version: base.orcadVersion, remoteDir, buildHash },
    previousBase: { orcadVersion: base.orcadVersion, buildHash }
  }
}

/** Retiring slots and runtimes is queued for the serving generation, which re-reads every pin when it runs. */
export type OrcadSettlementMaintenance = {
  transactionId: string
  settled: 'activated' | 'rolled-back'
  candidateVersion: string
}

export function orcadSettlementMaintenance(
  transaction: Pick<OrcadActivateTransaction, 'transactionId' | 'candidateVersion'>,
  settled: OrcadSettlementMaintenance['settled']
): OrcadSettlementMaintenance {
  const { transactionId, candidateVersion } = transaction
  return { transactionId, settled, candidateVersion }
}

/** Journal first, then the record: a crash between the two is finished by recovery, never undone. */
export async function commitActivatedOrcadSlot(options: {
  slotOpts: OrcadSlotOptions
  userDataPath: string
  intent: OrcadPendingActivationIntent
  recordBefore: OrcadActivationRecord
  snapshot: OrcadStateSnapshot | null
  transaction: OrcadActivateTransaction
  /** The base build a first cutover replaces; boot rollback returns to it only against this identity. */
  previousBase: OrcadBaseIdentity | undefined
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
  await writeOrcadActivationTransaction(
    options.slotOpts,
    withOrcadActivationCandidateReady(options.transaction, recordAfter, now)
  )
  await writeOrcadActivationRecord(options.slotOpts, recordAfter)
  // A notice from an earlier attempt at this version would contradict the commit.
  await clearOrcadUpdateFailureNotice(options.userDataPath).catch(() => undefined)
}

/**
 * The candidate never committed, so the snapshot is put back over anything it wrote, under the
 * profile's exclusive admission. If another owner is live or the restore cannot be done, fence,
 * journal and snapshot stay and nothing is started.
 */
export async function settleUnactivatedOrcadCandidate(options: {
  slotOpts: OrcadSlotOptions
  userDataPath: string
  intent: OrcadPendingActivationIntent
  transaction: OrcadActivateTransaction
  incumbent: OrcadSlotIdentity
  /** False while the candidate was never spawned, so there is no state to compare. */
  launched: boolean
  lock: OrcadActivationLockControl
  why: string
}): Promise<{ restored: true } | { restored: false; reason: string }> {
  const { intent, transaction } = options
  const failure = await putTransactionIncumbentBack(
    supervisedOrcadRecoveryOptions({ ...options.slotOpts, userDataPath: options.userDataPath }),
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
  await writeOrcadUpdateFailureNotice(options.userDataPath, intent.candidateAppVersion, reason)
  return failure ? { restored: false, reason } : { restored: true }
}
