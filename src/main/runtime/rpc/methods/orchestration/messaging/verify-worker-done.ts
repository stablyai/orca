import { runWorkerVerification } from '../../../../orchestration/workers/reports/run-worker-verification'
import { getWorkerVerification } from '../../../../orchestration/db/worker-verification-store'
import { findConflictingActiveAttempt } from '../../../../orchestration/db/dispatch-context/attempt-task-settlement'
import { isEarlierTaskOfDispatch } from '../../../../orchestration/db/dispatch-context/worker-follow-up-lineage'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import {
  canVerifyWorkerReport,
  hasLifecycleAuthority
} from '../../../../orchestration/workers/reports/worker-report-admission'
import { parseRemoteWorkerPayload } from './message-payload'
import { lifecycleRefusal } from './worker-lifecycle-send-refusal'
import { sendPointToPointMessage, type PointToPointArgs } from './send-point-to-point'

const checksInFlight = new Set<string>()
const checksWithUnconfirmedShutdown = new Set<string>()

export async function sendPointToPointWithWorkerVerification(
  args: PointToPointArgs
): Promise<ReturnType<typeof sendPointToPointMessage>> {
  const { params, runtime, db, from, dispatchId, senderPaneKey, resolveProcessIncarnation } = args
  args.revalidateLegacyCoordinator?.()
  if (params.type !== 'worker_done') {
    return sendPointToPointMessage(args)
  }
  const report = parseRemoteWorkerPayload(params.payload)
  const candidate =
    dispatchId && report?.outcome === 'succeeded'
      ? db.dispatches.getDispatchContextById(dispatchId)
      : undefined
  const taskVerification = candidate && getWorkerVerification(db, candidate.task_id)
  const check =
    candidate &&
    taskVerification &&
    report?.dispatchId === candidate.id &&
    !report._orcaLifecycleRejection &&
    (report.taskId === candidate.task_id ||
      (typeof report.taskId === 'string' &&
        isEarlierTaskOfDispatch(db, candidate, report.taskId))) &&
    canVerifyWorkerReport(db, candidate) &&
    hasLifecycleAuthority(candidate, {
      from_handle: from,
      sender_pane_key: senderPaneKey ?? null
    }) &&
    !findConflictingActiveAttempt(db, candidate.task_id, candidate.id) &&
    !lifecycleRefusal({
      db,
      dispatch: candidate,
      from,
      paneKey: senderPaneKey,
      processIncarnation: resolveProcessIncarnation(),
      taskId: candidate.task_id,
      coordinatorMutation: false,
      workerReport: true
    })
      ? { dispatchId: candidate.id, command: taskVerification.command }
      : undefined
  const checkedProcess = check && resolveProcessIncarnation()
  const verificationWorkspace = (id: string) =>
    db.workerDispatches.getWorkerDispatch(id)?.worktree_id ??
    runtime.parts.orchestration.getOrchestrationDispatchAuthority(from)?.worktreeId
  const workspaceId = check && verificationWorkspace(check.dispatchId)
  const checkKey = workspaceId ?? check?.dispatchId
  if (checkKey && checksWithUnconfirmedShutdown.has(checkKey)) {
    throw new OrchestrationError(
      'verification_termination_unconfirmed',
      'Orca could not confirm that the previous verifier stopped. Confirm it has stopped before restarting Orca and retrying.'
    )
  }
  if (checkKey && checksInFlight.has(checkKey)) {
    throw new OrchestrationError(
      'verification_pending',
      'Verification is already running for this workspace.'
    )
  }
  if (checkKey) {
    checksInFlight.add(checkKey)
  }

  try {
    const verification = check
      ? workspaceId
        ? await runWorkerVerification(runtime, workspaceId, check.command)
        : {
            status: 'failed' as const,
            exitCode: null,
            outputTail: 'The Dispatch has no managed workspace.'
          }
      : undefined
    if (verification?.status === 'termination_unconfirmed') {
      if (checkKey) {
        checksWithUnconfirmedShutdown.add(checkKey)
      }
      throw new OrchestrationError(
        'verification_termination_unconfirmed',
        'Orca could not confirm that the verification process tree stopped.',
        { outputTail: verification.outputTail }
      )
    }
    if (
      check &&
      (resolveProcessIncarnation() !== checkedProcess ||
        verificationWorkspace(check.dispatchId) !== workspaceId)
    ) {
      throw new OrchestrationError(
        'worker_identity_changed',
        'The worker changed while verification was running.'
      )
    }
    return sendPointToPointMessage(args, verification)
  } finally {
    if (checkKey) {
      checksInFlight.delete(checkKey)
    }
  }
}
