import { withoutCallerWorkspaceCheck } from '../../../../orchestration/db/messages/record-workspace-pr-check'
import { checkWorkerDoneWorkspacePrs } from './worker-done-workspace-check'
import { parseOrcaSessionAddress } from '../../../../../../shared/agent-session/identity/orca-session-address'
import type {
  MessagePriority,
  MessageType
} from '../../../../orchestration/db/orchestration-records'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import {
  isFederatedRelaySender,
  reconcileLifecycleMessage
} from '../../../../orchestration/workers/lifecycle/lifecycle-reconciliation'
import { bindCoordinatorMutationPayload } from '../../../../orchestration/workers/reports/dispatch-message-binding'
import { isDispatchMutationMessageType } from '../../../../../../shared/rpc-contract/orchestration/orchestration-params'
import { parseMessageTaskId, withMessageTaskId } from './message-payload'
import { isDispatchAssignee } from '../../../../orchestration/db/dispatch-context/dispatch-lookup'
import { isEarlierTaskOfDispatch } from '../../../../orchestration/db/dispatch-context/worker-follow-up-lineage'
import type { SendParams } from './send-params'
import { legacyWorkerDeliveryContract } from '../routing'
import { exposeMessage } from './mailbox-message-receipt'
import { WORKER_DONE_RECORDED_NEXT } from '../receipt-next'
import { recordReceiptForPostCommitNudge } from './mutation-replay-nudge'
import type { SendRecipientWarning } from './recipient-routing'
import {
  workerReportRefusal,
  type WorkerReportRefusal
} from '../../../../orchestration/workers/reports/worker-report-admission'
import type { z } from 'zod'

type SendParamsInput = z.infer<typeof SendParams>
type SendReceipt = <T extends object>(receipt: T) => T & { warnings?: SendRecipientWarning[] }

export function sendPointToPointMessage(args: {
  params: SendParamsInput
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  from: string
  to: string
  dispatchId: string | undefined
  messageRunId: string | undefined
  senderPaneKey: string | undefined
  legacyCoordinatorRunId: string | undefined
  /** How `from` was admitted; a restart-reissued worker carries its proven current terminal. */
  reporter: {
    processIncarnation: () => string | null
    recovered: { dispatchId: string; handle: string } | null
  }
  revalidateLegacyCoordinator: (() => string) | undefined
  recordMutationReceipt: ((receipt: unknown) => void) | undefined
  markWorkerDoneMutationEffectFree: (() => void) | undefined
  withSendWarnings: SendReceipt
}): unknown {
  const {
    params,
    runtime,
    db,
    from,
    to,
    dispatchId,
    messageRunId,
    senderPaneKey,
    legacyCoordinatorRunId,
    revalidateLegacyCoordinator,
    recordMutationReceipt,
    markWorkerDoneMutationEffectFree,
    withSendWarnings,
    reporter
  } = args
  const resolveProcessIncarnation = () => reporter.processIncarnation() ?? undefined
  revalidateLegacyCoordinator?.()
  const messageType = (params.type ?? 'status') as MessageType
  const processIncarnation = isDispatchMutationMessageType(messageType)
    ? resolveProcessIncarnation()
    : undefined
  const commitMessage = (): { receipt: unknown; nudge: () => void } => {
    const dispatch = dispatchId ? db.getDispatchContextById(dispatchId) : undefined
    const quotedTaskId = parseMessageTaskId(params.payload)
    // A report names its Task by its Dispatch; an earlier Task of the follow-up chain is relabelled before anything reads it.
    const staleTaskId =
      dispatch &&
      quotedTaskId &&
      isDispatchMutationMessageType(messageType) &&
      messageType !== 'heartbeat' &&
      isEarlierTaskOfDispatch(db, dispatch, quotedTaskId)
        ? quotedTaskId
        : undefined
    const payload =
      dispatch && staleTaskId ? withMessageTaskId(params.payload, dispatch.task_id) : params.payload
    const staleTaskWarning: SendRecipientWarning | undefined =
      dispatch && staleTaskId
        ? {
            code: 'stale_task_id',
            recipient: to,
            message: `Task ${staleTaskId} is an earlier task of this worker; Orca read it as task ${dispatch.task_id} of Dispatch ${dispatch.id}. Use task ${dispatch.task_id} from now on.`
          }
        : undefined
    const withReportWarnings: SendReceipt = (receipt) => {
      const sent = withSendWarnings(receipt)
      return staleTaskWarning
        ? { ...sent, warnings: [...(sent.warnings ?? []), staleTaskWarning] }
        : sent
    }
    // The chat the sender addressed, before routing rewrote `to` to its Run or Dispatch mailbox.
    const addressedSession = parseOrcaSessionAddress(params.to)
    const msg = db.insertMessage({
      from,
      to,
      ...(addressedSession ? { addressedSession } : {}),
      subject: params.subject,
      body: params.body,
      type: messageType,
      priority: params.priority as MessagePriority,
      threadId: params.threadId,
      payload: dispatch
        ? bindCoordinatorMutationPayload(
            messageType,
            withoutCallerWorkspaceCheck(payload),
            dispatch.id
          )
        : withoutCallerWorkspaceCheck(payload),
      senderPaneKey,
      senderDispatchId:
        dispatch && isDispatchAssignee(dispatch, from, senderPaneKey) ? dispatch.id : undefined,
      runId: messageRunId,
      deliveryContract: legacyWorkerDeliveryContract(
        runtime,
        messageRunId ?? legacyCoordinatorRunId,
        to
      )
    })
    if (isDispatchMutationMessageType(msg.type)) {
      const taskId = parseMessageTaskId(payload)
      const coordinatorMutation = msg.type === 'escalation' || msg.type === 'decision_gate'
      const refusal = lifecycleRefusal({
        db,
        dispatch,
        from,
        paneKey: senderPaneKey,
        processIncarnation,
        taskId,
        coordinatorMutation,
        workerReport: msg.type === 'worker_done'
      })
      if (refusal) {
        const rejection =
          db.convertLifecycleMessageToRejection(msg.id, refusal.code, refusal.reason) ?? msg
        const receipt = withReportWarnings({
          message: exposeMessage(rejection),
          lifecycle: {
            action: 'rejected',
            code: refusal.code,
            reason: refusal.reason
          }
        })
        // No Dispatch means no coordinator can act on it; mark it read and record the receipt
        // directly, since recordReceiptForPostCommitNudge would default a replay nudge.
        if (!dispatch) {
          db.markAsRead([msg.id], { kind: 'orca' })
          recordMutationReceipt?.(receipt)
          return { receipt, nudge: () => undefined }
        }
        return recordReceiptForPostCommitNudge(recordMutationReceipt, receipt, () =>
          runtime.notifyMessageArrived(rejection.to_handle, rejection.type)
        )
      }
    }

    if (msg.type === 'worker_done' || msg.type === 'heartbeat') {
      const reconciled = reconcileLifecycleMessage(db, msg)
      // Suppressed mail is already read; do not wake a waiter to an empty inbox.
      if (reconciled.action === 'suppressed') {
        return recordReceiptForPostCommitNudge(
          recordMutationReceipt,
          withReportWarnings({ message: exposeMessage(msg) }),
          () => undefined
        )
      }
      if (reconciled.action === 'rejected') {
        const rejection = db.getMessageById(msg.id) ?? msg
        const receipt = withReportWarnings({
          message: exposeMessage(rejection),
          lifecycle: reconciled
        })
        return recordReceiptForPostCommitNudge(recordMutationReceipt, receipt, () =>
          runtime.notifyMessageArrived(rejection.to_handle, rejection.type)
        )
      }
      const checkWarnings =
        msg.type === 'worker_done' &&
        (reconciled.action === 'completed' || reconciled.action === 'failed')
          ? checkWorkerDoneWorkspacePrs({
              runtime,
              db,
              msg,
              settled: reconciled,
              terminal: reportingTerminal(reporter, reconciled.dispatchId, from),
              to
            })
          : []
      const receipt = withReportWarnings(
        msg.type === 'worker_done'
          ? {
              message: exposeMessage(msg),
              lifecycle: reconciled,
              ...(reconciled.action === 'completed' || reconciled.action === 'failed'
                ? { next: WORKER_DONE_RECORDED_NEXT }
                : {})
            }
          : { message: exposeMessage(msg) }
      )
      return recordReceiptForPostCommitNudge(
        recordMutationReceipt,
        checkWarnings.length
          ? { ...receipt, warnings: [...(receipt.warnings ?? []), ...checkWarnings] }
          : receipt,
        () => runtime.notifyMessageArrived(msg.to_handle, msg.type)
      )
    }
    const receipt = withReportWarnings({ message: exposeMessage(msg) })
    return recordReceiptForPostCommitNudge(recordMutationReceipt, receipt, () =>
      runtime.notifyMessageArrived(msg.to_handle, msg.type)
    )
  }
  // Wake the Run only after worker_done mail, settlement and replay receipt commit atomically.
  if (messageType === 'worker_done') {
    markWorkerDoneMutationEffectFree?.()
  }
  const committed =
    messageType === 'worker_done'
      ? db.commitWorkerDoneMessageMutation(commitMessage)
      : commitMessage()
  committed.nudge()
  return committed.receipt
}

type LifecycleRefusal = {
  code: 'sender_not_assignee' | 'task_dispatch_mismatch' | WorkerReportRefusal['code']
  reason: string
}

function lifecycleRefusal(args: {
  db: OrchestrationDb
  dispatch: ReturnType<OrchestrationDb['getDispatchContextById']>
  from: string
  paneKey: string | undefined
  processIncarnation: string | undefined
  taskId: string | undefined
  coordinatorMutation: boolean
  workerReport: boolean
}): LifecycleRefusal | null {
  const {
    db,
    dispatch,
    from,
    paneKey,
    processIncarnation,
    taskId,
    coordinatorMutation,
    workerReport
  } = args
  if (!dispatch) {
    return coordinatorMutation
      ? {
          code: 'sender_not_assignee',
          reason:
            'No active Dispatch belongs to this message sender. Send --type status instead; `orca orchestration gate-create` only blocks a Task in a Run you coordinate.'
        }
      : null
  }
  if (workerReport && isFederatedRelaySender(db, dispatch.id, from, paneKey)) {
    return {
      code: 'sender_not_assignee',
      reason: `Only the paired server's relay can report as ${from}.`
    }
  }
  if (coordinatorMutation && taskId && taskId !== dispatch.task_id) {
    return {
      code: 'task_dispatch_mismatch',
      reason: `Task ${taskId} does not belong to Dispatch ${dispatch.id}.`
    }
  }
  const refusal = workerReportRefusal({
    dispatchId: dispatch.id,
    from,
    workerState: db.getWorkerDispatch(dispatch.id)?.state,
    processCurrent:
      !dispatch.process_incarnation ||
      db.isDispatchProcessCurrent({
        dispatchId: dispatch.id,
        paneKey: paneKey ?? null,
        processIncarnation: processIncarnation ?? null
      })
  })
  if (refusal || dispatch.process_incarnation) {
    return refusal
  }
  return !coordinatorMutation ||
    db.isDispatchMessageSender({ dispatchId: dispatch.id, handle: from, paneKey })
    ? null
    : {
        code: 'sender_not_assignee',
        reason: `Terminal ${from} does not own Dispatch ${dispatch.id}.`
      }
}

/** Formats printed commands for the reporter's terminal: a reminted worker's exported handle names
 *  none now, its revalidated one does. Classification and parent stay with the settled Dispatch. */
function reportingTerminal(
  reporter: Parameters<typeof sendPointToPointMessage>[0]['reporter'],
  dispatchId: string,
  from: string
): string {
  const { recovered } = reporter
  return recovered?.dispatchId === dispatchId && reporter.processIncarnation()
    ? recovered.handle
    : from
}
