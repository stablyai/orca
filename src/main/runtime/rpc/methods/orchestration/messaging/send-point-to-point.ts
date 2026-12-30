import type { OrchestrationSendResult } from '#shared/orchestration/mailbox/orchestration-send-result'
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
import {
  bindCoordinatorMutationPayload,
  workerReportSettings
} from '../../../../orchestration/workers/reports/dispatch-message-binding'
import { isNewWorkPaused } from '#shared/settings/new-work-pause'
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
import {
  workerReportRefusal,
  type WorkerReportRefusal
} from '../../../../orchestration/workers/reports/worker-report-admission'
import { interruptWorkerTurnAndNudge, withUnavailableSendInterrupt } from './worker-turn-interrupt'
import {
  prepareSentSessionRequest,
  type CapturedSentSessionRequest
} from './sent-session-request-journal'
import { stageSentSessionRequest, type FinishPublication } from './sent-session-request-recovery'
import type { SentSessionRequestReceiptKey } from '../../../../orchestration/db/mutation-receipts/mutation-receipt-store'
import type { z } from 'zod'

export function sendPointToPointMessage(args: {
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
  /** `joinsWorkersItMails` */
  joinWorker?: (mail: { to: string; redirectedDispatchId?: string }) => void
}): { receipt: OrchestrationSendResult; finishPublication?: FinishPublication } {
  const { params, runtime, db, from, to, dispatchId, messageRunId, senderPaneKey } = args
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
    args.joinWorker?.(args)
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
        const rejection = db.inbox.getMessageById(msg.id) ?? msg
        const receipt = withReportWarnings({
          message: exposeMessage(rejection),
          lifecycle: reconciled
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
                ? { next: WORKER_DONE_RECORDED_NEXT }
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
  if (messageType === 'worker_done') {
    markWorkerDoneMutationEffectFree?.()
  }
  const committed =
    messageType === 'worker_done'
      ? db.messages.commitMessageMutation(commitMessage)
      : commitMessage()
  // While new work is paused the new mail is held, so the running turn finishes.
  if (params.interrupt && !isNewWorkPaused(runtime.parts.host.peekStore()?.getSettings?.())) {
    // The Stop binds to the Dispatch the sender named; routing may have moved the mail elsewhere.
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
  const receipt = withUnavailableSendInterrupt(committed.receipt, params.interrupt)
  return { ...committed, receipt }
}

type LifecycleRefusal = {
  code: 'sender_not_assignee' | 'task_dispatch_mismatch' | WorkerReportRefusal['code']
  reason: string
}

function lifecycleRefusal(args: {
  db: OrchestrationDb
  dispatch: ReturnType<OrchestrationDb['dispatches']['getDispatchContextById']>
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
    workerState: db.workerDispatches.getWorkerDispatch(dispatch.id)?.state,
    processCurrent:
      !dispatch.process_incarnation ||
      db.workerStops.isDispatchProcessCurrent({
        dispatchId: dispatch.id,
        paneKey: paneKey ?? null,
        processIncarnation: processIncarnation ?? null
      })
  })
  if (refusal || dispatch.process_incarnation) {
    return refusal
  }
  return !coordinatorMutation ||
    db.dispatchLookup.isDispatchMessageSender({ dispatchId: dispatch.id, handle: from, paneKey })
    ? null
    : {
        code: 'sender_not_assignee',
        reason: `Terminal ${from} does not own Dispatch ${dispatch.id}.`
      }
}
