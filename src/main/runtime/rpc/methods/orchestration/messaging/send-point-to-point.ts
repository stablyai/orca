import type { WorkerVerification } from '../../../../orchestration/db/worker-verification-store'
import { dispatchReportMailbox } from '../../../../orchestration/workers/reports/dispatch-report-mailbox'
import { lifecycleRefusal } from './worker-lifecycle-send-refusal'
import type { OrchestrationSendResult } from '#shared/orchestration/mailbox/orchestration-send-result'
import { parseOrcaSessionAddress } from '../../../../../../shared/agent-session/identity/orca-session-address'
import type {
  MessagePriority,
  MessageType
} from '../../../../orchestration/db/orchestration-records'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { reconcileLifecycleMessage } from '../../../../orchestration/workers/lifecycle/lifecycle-reconciliation'
import {
  bindCoordinatorMutationPayload,
  workerReportSettings
} from '../../../../orchestration/workers/reports/dispatch-message-binding'
import { isDispatchMutationMessageType } from '../../../../../../shared/rpc-contract/orchestration/orchestration-params'
import { parseMessageTaskId, withMessageTaskId } from './message-payload'
import { isDispatchAssignee } from '../../../../orchestration/db/dispatch-context/dispatch-lookup'
import { isEarlierTaskOfDispatch } from '../../../../orchestration/db/dispatch-context/worker-follow-up-lineage'
import type { SendParams } from './send-params'
import { legacyWorkerDeliveryContract } from '../routing'
import { exposeMessage } from './mailbox-message-receipt'
import { WORKER_DONE_RECORDED_NEXT } from '../receipt-next'
import { recordReceiptForPostCommitNudge } from './mutation-replay-nudge'
import type { SendReceipt, SendRecipientWarning } from './send-recipient-warning'
import { interruptWorkerTurnAndNudge } from './worker-turn-interrupt'
import {
  prepareSentSessionRequest,
  type CapturedSentSessionRequest
} from './sent-session-request-journal'
import { stageSentSessionRequest, type FinishPublication } from './sent-session-request-recovery'
import type { SentSessionRequestReceiptKey } from '../../../../orchestration/db/mutation-receipts/mutation-receipt-store'
import type { z } from 'zod'

export type PointToPointArgs = {
  params: z.infer<typeof SendParams>
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  from: string
  to: string
  dispatchId: string | undefined
  redirectedDispatchId: string | undefined
  messageRunId: string | undefined
  senderPaneKey: string | undefined
  legacyCoordinatorRunId: string | undefined
  resolveProcessIncarnation: () => string | undefined
  revalidateLegacyCoordinator: (() => string) | undefined
  recordMutationReceipt: ((receipt: unknown) => void) | undefined
  markWorkerDoneMutationEffectFree: (() => void) | undefined
  /** A waiting `check --wait` takes this mail, read before it was stored. */
  takenByWaiter: boolean
  sentSessionRequest: CapturedSentSessionRequest | null
  mutationReceiptKey: SentSessionRequestReceiptKey | undefined
  withSendWarnings: SendReceipt
  /** Links the stored mail to the group member's room turn that sent it. */
  bindGroupMail: (messageId: string) => void
}

export function sendPointToPointMessage(
  args: PointToPointArgs,
  verification?: WorkerVerification
): { receipt: OrchestrationSendResult; finishPublication?: FinishPublication } {
  const { params, runtime, db, from, dispatchId, messageRunId, senderPaneKey } = args
  const {
    legacyCoordinatorRunId,
    resolveProcessIncarnation,
    recordMutationReceipt,
    markWorkerDoneMutationEffectFree,
    sentSessionRequest,
    mutationReceiptKey,
    withSendWarnings
  } = args
  args.revalidateLegacyCoordinator?.()
  const messageType = (params.type ?? 'status') as MessageType
  const processIncarnation = isDispatchMutationMessageType(messageType)
    ? resolveProcessIncarnation()
    : undefined
  const commitMessage = (): {
    receipt: OrchestrationSendResult
    nudge: () => void
    notificationId?: string
    finishPublication?: FinishPublication
  } => {
    const dispatch = dispatchId ? db.dispatches.getDispatchContextById(dispatchId) : undefined
    const to = verification && dispatch ? dispatchReportMailbox(db, dispatch) : args.to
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
    const senderDispatchId =
      dispatch && isDispatchAssignee(dispatch, from, senderPaneKey) ? dispatch.id : undefined
    const deliveryRun = messageRunId ?? legacyCoordinatorRunId
    const msg = db.messages.insertMessage({
      from,
      to,
      // Keep the chat the sender addressed before routing to the Run or Dispatch mailbox.
      addressedSession: parseOrcaSessionAddress(params.to) ?? undefined,
      redirectedDispatchId: args.redirectedDispatchId,
      subject: params.subject,
      body: params.body,
      type: messageType,
      priority: params.priority as MessagePriority,
      threadId: params.threadId,
      payload: dispatch
        ? bindCoordinatorMutationPayload(messageType, payload, dispatch.id)
        : payload,
      senderPaneKey,
      senderDispatchId,
      workerSettings: workerReportSettings(db, messageType, senderDispatchId),
      runId: messageRunId,
      deliveryContract: legacyWorkerDeliveryContract(runtime, deliveryRun, to)
    })
    args.bindGroupMail(msg.id)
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
          db.inbox.convertLifecycleMessageToRejection(msg.id, refusal.code, refusal.reason) ?? msg
        const receipt = withReportWarnings({
          message: exposeMessage(rejection),
          lifecycle: {
            action: 'rejected' as const,
            code: refusal.code,
            reason: refusal.reason
          }
        })
        // No Dispatch means no coordinator can act on it; mark it read and record the receipt
        // directly, since recordReceiptForPostCommitNudge would default a replay nudge.
        if (!dispatch) {
          db.inbox.markAsRead([msg.id], { kind: 'orca' })
          recordMutationReceipt?.(receipt)
          return { receipt, nudge: () => undefined }
        }
        return recordReceiptForPostCommitNudge(recordMutationReceipt, receipt, () =>
          runtime.parts.mail.notifyMessageArrived(rejection.to_handle, rejection.type)
        )
      }
    }

    if (msg.type === 'worker_done' || msg.type === 'heartbeat') {
      const reconciled = reconcileLifecycleMessage(db, msg, undefined, verification)
      // Suppressed mail is already read; do not wake a waiter to an empty inbox.
      if (reconciled.action === 'suppressed') {
        return recordReceiptForPostCommitNudge(
          recordMutationReceipt,
          withReportWarnings({ message: exposeMessage(msg) }),
          () => undefined
        )
      }
      if (reconciled.action === 'rejected') {
        const rejection = db.inbox.getMessageById(msg.id) ?? msg
        const receipt = withReportWarnings({
          message: exposeMessage(rejection),
          lifecycle: reconciled,
          ...(verification ? { verification } : {})
        })
        return recordReceiptForPostCommitNudge(recordMutationReceipt, receipt, () =>
          runtime.parts.mail.notifyMessageArrived(rejection.to_handle, rejection.type)
        )
      }
      const receipt = withReportWarnings(
        msg.type === 'worker_done'
          ? {
              message: exposeMessage(msg),
              lifecycle: reconciled,
              ...(reconciled.action === 'completed' || reconciled.action === 'failed'
                ? {
                    next: WORKER_DONE_RECORDED_NEXT,
                    verification: verification ?? { status: 'skipped' as const }
                  }
                : {})
            }
          : { message: exposeMessage(msg) }
      )
      return recordReceiptForPostCommitNudge(recordMutationReceipt, receipt, () =>
        runtime.parts.mail.notifyMessageArrived(msg.to_handle, msg.type)
      )
    }
    const receipt = withReportWarnings({ message: exposeMessage(msg) })
    const publication = prepareSentSessionRequest(runtime, msg.to_handle, sentSessionRequest, msg)
    const staged = stageSentSessionRequest(db, mutationReceiptKey, publication)
    const notify = () => runtime.parts.mail.notifyMessageArrived(msg.to_handle, msg.type)
    return {
      ...recordReceiptForPostCommitNudge(recordMutationReceipt, receipt, () =>
        staged ? staged.notify(notify) : notify()
      ),
      finishPublication: staged?.finish,
      notificationId: publication?.messageId
    }
  }
  // Wake the Run only after worker_done mail, settlement and replay receipt commit atomically.
  if (messageType === 'worker_done' && !verification) {
    markWorkerDoneMutationEffectFree?.()
  }
  const committed =
    messageType === 'worker_done'
      ? db.messages.commitMessageMutation(commitMessage)
      : commitMessage()
  if (params.interrupt) {
    // The Stop binds to the Dispatch the sender named; routing may have moved the mail elsewhere.
    const { to } = args
    const interrupt = interruptWorkerTurnAndNudge(
      db,
      to,
      committed.nudge,
      (nudge) =>
        runtime.parts.workers.interruptTerminalWorkerAndNudge(
          { addressed: params.to ?? to, mailbox: to, takenByWaiter: args.takenByWaiter },
          nudge
        ),
      committed.notificationId
    )
    return { ...committed, receipt: { ...committed.receipt, interrupt } }
  }
  committed.nudge()
  return committed
}
