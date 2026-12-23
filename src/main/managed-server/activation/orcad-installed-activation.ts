/** Journal durably before mutation so interrupted deploys can finish or recover. Release the fence only once the host is provably settled on one slot. */
import { orcadRemoteBaseDir } from '../install/orcad-remote-windows-node'
import { randomUUID } from 'node:crypto'
import type { OrcadDeployOptions, OrcadDeployResult } from '../install/orcad-remote-deploy'
import { withActivatedVersion } from './orcad-activation-record'
import {
  readOrcadActivationRecord,
  writeOrcadActivationRecord
} from './orcad-activation-record-store'
import { launchAndJudgeOrcadSlot } from './orcad-candidate-launch-verdict'
import {
  asksCandidateForLiveDaemons,
  awaitsCandidateDaemonProbe,
  censusForLockedRecord,
  orcadUpdatePlanner,
  type OrcadUpdatePlan
} from './orcad-activation-census'
import { stopOrcadForActivation } from './orcad-activation-stop'
import { ORCAD_LOG_FILENAME } from '../install/orcad-remote-host-support'
import {
  ORCAD_SNAPSHOT_SPACE_INSUFFICIENT_CODE,
  orcadSnapshotRoomRefusal
} from '../host-state/orcad-snapshot-room'
import { orcadSnapshotDirName } from '../host-state/orcad-state-snapshot'
import { captureOrcadActivationSnapshot } from './orcad-activation-snapshot-capture'
import { joinRemotePath } from '../../ssh/remote-host/ssh-remote-platform'
import { computeLocalOrcadBuildHash } from '../install/orcad-local-build-hash'
import { preflightOrcadCandidate } from './orcad-candidate-preflight'
import type { OrcadActivationLockControl } from './orcad-activation-lock'
import type { OrcadActivateTransaction } from './orcad-activation-transaction'
import {
  createOrcadActivationTransaction,
  withOrcadActivationCandidateReady,
  withOrcadActivationIncumbentStopped,
  withOrcadActivationSnapshot
} from './orcad-activation-transaction-transitions'
import { writeOrcadActivationTransaction } from './orcad-activation-transaction-store'
import { execOrcadRemoteOr, withoutAbortSignal } from '../install/orcad-remote-runtime-control'
import {
  initialOrcadActivationAdmissionCommand,
  parseInitialOrcadActivationAdmission
} from './orcad-initial-activation-admission'
import { orcadSlotDir, type OrcadSlotIdentity } from './orcad-recovery-slot'
import {
  resolveTransactionIncumbent,
  restartAfterSnapshotFailure,
  restoreAfterRejectedCandidate
} from './orcad-transaction-incumbent'
import { withOrcadLogTail } from '../install/orcad-remote-log-tail'
import { orcadCandidateLaunchFailureCode } from '../../orcad/diagnostics/orcad-host-unavailable'
import { errorMessage } from '../../../shared/errors/error-message'

type Outcome = Extract<OrcadDeployResult, { outcome: 'installed-not-activated' }>

export const ORCAD_ACTIVATION_POLICY_REFUSED_CODE = 'orcad_activation_policy_refused'

export async function activateInstalledOrcad(
  options: OrcadDeployOptions & { localOrcadDir: string },
  fullVersion: string,
  remoteDir: string,
  lock: OrcadActivationLockControl
): Promise<OrcadDeployResult> {
  const now = options.now ?? ((): Date => new Date())
  const notActivated = (
    code: string,
    reason: string,
    extra: { startCheckFailed?: true; forceable?: true; liveTerminals?: number } = {}
  ): Outcome => ({ outcome: 'installed-not-activated', fullVersion, code, reason, ...extra })
  const deferred = (defer: Extract<OrcadUpdatePlan, { action: 'defer' }>): Outcome =>
    notActivated(defer.code, defer.reason, {
      ...(defer.forceable ? { forceable: true as const } : {}),
      ...(defer.liveTerminals !== undefined ? { liveTerminals: defer.liveTerminals } : {})
    })
  const record = await readOrcadActivationRecord(options)
  const planFor = orcadUpdatePlanner(record, fullVersion, options.force)
  const census = censusForLockedRecord(options, record)
  let plan = planFor(census)
  if (plan.action === 'noop') {
    return { outcome: 'already-active', fullVersion }
  }
  const refusal = options.admitRecord?.(record, fullVersion)
  if (refusal) {
    return notActivated(ORCAD_ACTIVATION_POLICY_REFUSED_CODE, refusal)
  }
  // Read the candidate's identity before any stop: a bundle without the Node launcher
  // (e.g. a standalone Bun build) must refuse here, while the incumbent still serves.
  let candidateBuildHash: string
  try {
    candidateBuildHash = computeLocalOrcadBuildHash(options.localOrcadDir)
  } catch (error) {
    return notActivated(
      'orcad_candidate_identity_unreadable',
      `The ${fullVersion} bundle at ${options.localOrcadDir} has no readable launcher to prove ` +
        `which build a launch serves: ${errorMessage(error)} Nothing was stopped.`,
      { startCheckFailed: true }
    )
  }
  const asksCandidate = asksCandidateForLiveDaemons(census, options.force)
  if (plan.action === 'defer' && !awaitsCandidateDaemonProbe(census, plan, asksCandidate)) {
    return deferred(plan)
  }
  const preflight = await preflightOrcadCandidate(
    { ...options, remoteInstallDir: remoteDir, fullVersion },
    asksCandidate
  )
  if ('failure' in preflight) {
    return notActivated(preflight.code, preflight.failure, { startCheckFailed: true })
  }
  const { hostDaemonProtocols } = preflight
  plan = planFor(census, hostDaemonProtocols)
  if (plan.action === 'defer') {
    return deferred(plan)
  }

  // Proven not running and unstartable (#52171): it is never relaunched here, so its hash is not needed.
  let leaveStopped = census.incumbentStopped === true
  let incumbent: OrcadSlotIdentity | null = null
  if (record.active) {
    const resolved = await resolveTransactionIncumbent(options, record.active, leaveStopped)
    if ('unverified' in resolved) {
      return notActivated(
        'orcad_incumbent_identity_unverifiable',
        `The active orcad ${record.active} build identity could not be verified before ` +
          `stopping it: ${resolved.unverified} Nothing was stopped.`
      )
    }
    incumbent = resolved
  } else {
    const admission = parseInitialOrcadActivationAdmission(
      await execOrcadRemoteOr(
        options,
        initialOrcadActivationAdmissionCommand(
          options.host,
          options.userDataDir,
          remoteDir,
          options.nodePath
        )
      )
    )
    if (admission.decision === 'defer') {
      return notActivated(admission.code, admission.reason)
    }
  }

  // Scan snapshot room before recount so slow scans cannot outdate stop admission.
  const roomless = await orcadSnapshotRoomRefusal(options, record, fullVersion)
  if (roomless) {
    return notActivated(ORCAD_SNAPSHOT_SPACE_INSUFFICIENT_CODE, roomless)
  }

  const startedAt = now()
  let transaction: OrcadActivateTransaction = createOrcadActivationTransaction({
    transactionId: randomUUID(),
    candidateVersion: fullVersion,
    appVersion: options.appVersion,
    recordBefore: record,
    snapshotDirName: orcadSnapshotDirName(fullVersion, startedAt.getTime()),
    now: startedAt
  })
  const beginMutating = (): void => {
    options.beforeActivationMutation?.()
    lock.retainOnError()
    // After mutation starts, cancellation would strand a stopped host; finish or roll back.
    options = withoutAbortSignal(options)
  }
  if (incumbent) {
    const fenced = await stopOrcadForActivation({
      options,
      incumbent,
      transaction,
      census,
      lock,
      now,
      planFor: (recounted) => planFor(recounted, hostDaemonProtocols),
      deferred,
      stale: () =>
        notActivated(
          'orcad_update_terminal_census_unavailable',
          'The server could not prove that its update admission fence is still active. Check again.'
        ),
      beginMutating,
      onSignalled: () => {
        leaveStopped = false
      },
      remoteDir
    })
    if ('refused' in fenced) {
      return fenced.refused
    }
    if (fenced.stopped) {
      return notActivated(
        'orcad_outgoing_stop_incomplete',
        `${fenced.stopped.reason} No snapshot was taken and the candidate was not started. Orca ` +
          'requires matching runtime readiness before signaling an incumbent and confirmed exit ' +
          'before snapshotting.'
      )
    }
  } else {
    await writeOrcadActivationTransaction(options, transaction)
    beginMutating()
  }
  transaction = withOrcadActivationIncumbentStopped(transaction, now())
  await writeOrcadActivationTransaction(options, transaction)

  const captured = await captureOrcadActivationSnapshot(options, transaction, record)
  if (captured.state === 'failed') {
    const { reason } = captured
    const restarted = incumbent
      ? ` The incumbent was stopped before snapshotting; ${await restartAfterSnapshotFailure(options, incumbent, lock, leaveStopped)}`
      : ''
    throw new Error(
      `Could not snapshot ${options.userDataDir} before activating ${fullVersion}` +
        `${reason ? `: ${reason}` : ''}. Orca's persisted state carries no schema version, so ` +
        'without a snapshot a rollback has no way back. Refusing to activate. Fix what stops ' +
        `the copy (often a full disk or quota on ${orcadRemoteBaseDir(options.host, options.remoteHome)}), ` +
        `then reconnect.${restarted}`
    )
  }
  const { snapshot } = captured
  transaction = withOrcadActivationSnapshot(transaction, captured.state, now())
  await writeOrcadActivationTransaction(options, transaction)

  const { verdict, launchError, launchOwnership, launchSpawnedPid } = await launchAndJudgeOrcadSlot(
    options,
    {
      remoteInstallDir: remoteDir,
      fullVersion,
      buildHash: candidateBuildHash
    }
  )
  if (verdict.decision === 'reject') {
    const [code, reason] =
      launchError === undefined
        ? [verdict.code, verdict.reason]
        : [
            orcadCandidateLaunchFailureCode(launchError),
            `The candidate failed while starting: ${errorMessage(launchError)}`
          ]
    const restored = await restoreAfterRejectedCandidate(options, lock, {
      launchedDir: orcadSlotDir(options, transaction.candidateVersion),
      launchedVersion: transaction.candidateVersion,
      transactionStartedAt: transaction.startedAt,
      incumbent,
      restoreState: transaction.snapshot,
      leaveIncumbentStopped: leaveStopped,
      launchOwnership,
      launchSpawnedPid
    })
    const located =
      `${reason} Candidate stderr is at ` +
      `${joinRemotePath(options.host, remoteDir, ORCAD_LOG_FILENAME)}. ${restored}`
    return notActivated(code, await withOrcadLogTail(options, remoteDir, located), {
      startCheckFailed: true
    })
  }

  const recordAfter = withActivatedVersion(record, fullVersion, snapshot, now(), options.appVersion)
  transaction = withOrcadActivationCandidateReady(transaction, recordAfter, now())
  await writeOrcadActivationTransaction(options, transaction)
  await writeOrcadActivationRecord(options, recordAfter)
  options.onActivationCommitted?.()
  return { outcome: 'installed-and-activated', fullVersion, verdict }
}
