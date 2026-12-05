import { parseOrcaSessionAddress } from '../../../../../../shared/agent-session/identity/orca-session-address'
import type {
  MessagePriority,
  MessageType
} from '../../../../orchestration/db/orchestration-records'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import {
  hasLifecycleAuthority,
  reconcileLifecycleMessage
} from '../../../../orchestration/workers/lifecycle/lifecycle-reconciliation'
import { bindCoordinatorMutationPayload } from '../../../../orchestration/workers/reports/dispatch-message-binding'
import { isDispatchMutationMessageType } from '../../../../../../shared/rpc-contract/orchestration/orchestration-params'
import { parseMessageTaskId, readMessagePayload, withMessageTaskId } from './message-payload'
import { isDispatchAssignee } from '../../../../orchestration/db/dispatch-context/dispatch-lookup'
import {
  readLifecycleRejectionMarker,
  reservedLifecycleRejection
} from '../../../../orchestration/db/lifecycle-rejection-marker'
import { recordMessageSenderDispatch } from '../../../../orchestration/db/messages/message-sender-dispatch'
import { isEarlierTaskOfDispatch } from '../../../../orchestration/db/dispatch-context/worker-follow-up-lineage'
import type { SendParams } from './send-params'
import { legacyWorkerDeliveryContract } from '../routing'
import { exposeMessage } from './mailbox-message-receipt'
import { WORKER_DONE_RECORDED_NEXT } from '../receipt-next'
import { recordReceiptForPostCommitNudge } from './mutation-replay-nudge'
import type { SendRecipientWarning } from './recipient-routing'
import { lifecycleRefusal } from './lifecycle-send-refusal'
import { interruptWorkerTurnAndNudge } from './worker-turn-interrupt'
import {
  prepareSentSessionRequest,
  type CapturedSentSessionRequest
} from './sent-session-request-journal'
import { stageSentSessionRequest } from './sent-session-request-recovery'
import type { SentSessionRequestReceiptKey } from '../../../../orchestration/db/mutation-receipts/mutation-receipt-store'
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
  resolveProcessIncarnation: () => string | undefined
  revalidateLegacyCoordinator: (() => string) | undefined
  recordMutationReceipt: ((receipt: unknown) => void) | undefined
  markWorkerDoneMutationEffectFree: (() => void) | undefined
  /** A waiting `check --wait` takes this mail, read before it was stored. */
  takenByWaiter: boolean
  sentSessionRequest: CapturedSentSessionRequest | null
  mutationReceiptKey: SentSessionRequestReceiptKey | undefined
  withSendWarnings: SendReceipt
}): { receipt: unknown; finishPublication?: (receipt: unknown) => Promise<unknown> } {
  const { params, runtime, db, from, to, dispatchId, messageRunId, senderPaneKey } = args
  const {
    legacyCoordinatorRunId,
    resolveProcessIncarnation,
    revalidateLegacyCoordinator,
    recordMutationReceipt,
    markWorkerDoneMutationEffectFree,
    sentSessionRequest,
    mutationReceiptKey,
    withSendWarnings
  } = args
  revalidateLegacyCoordinator?.()
  const messageType = (params.type ?? 'status') as MessageType
  const coordinatorMutation = messageType === 'escalation' || messageType === 'decision_gate'
  const processIncarnation = isDispatchMutationMessageType(messageType)
    ? resolveProcessIncarnation()
    : undefined
  const supplied = readMessagePayload(params.payload)
  const quotedTaskId = typeof supplied.taskId === 'string' ? supplied.taskId : undefined
  const reserved =
    (messageType === 'worker_done' || messageType === 'heartbeat') &&
    readLifecycleRejectionMarker(supplied)
  const commitMessage = (
    ownsTransaction: boolean
  ): {
    receipt: object
    nudge: () => void
    notificationId?: string
    finishPublication?: (receipt: unknown) => Promise<unknown>
  } => {
    const dispatch = dispatchId ? db.getDispatchContextById(dispatchId) : undefined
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
    const senderDispatchId =
      dispatch && isDispatchAssignee(dispatch, from, senderPaneKey) ? dispatch.id : undefined
    let refusal = isDispatchMutationMessageType(messageType)
      ? (lifecycleRefusal({
          db,
          dispatch,
          from,
          paneKey: senderPaneKey,
          processIncarnation,
          taskId: staleTaskId ? dispatch?.task_id : quotedTaskId,
          coordinatorMutation,
          workerReport: messageType === 'worker_done'
        }) ?? (reserved ? reservedLifecycleRejection(messageType) : null))
      : null
    // An unbound or differently attributed heartbeat can still be refused during reconciliation.
    const uncertainHeartbeat =
      messageType === 'heartbeat' &&
      typeof supplied.dispatchId === 'string' &&
      supplied.dispatchId.length > 0 &&
      (!dispatch ||
        supplied.dispatchId !== dispatch.id ||
        !hasLifecycleAuthority(dispatch, {
          from_handle: from,
          sender_pane_key: senderPaneKey ?? null
        }))
    if (!ownsTransaction && (refusal || uncertainHeartbeat)) {
      return db.commitWorkerDoneMessageMutation(() => commitMessage(true))
    }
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
        ? bindCoordinatorMutationPayload(messageType, payload, dispatch.id)
        : payload,
      senderPaneKey,
      senderDispatchId,
      runId: messageRunId,
      deliveryContract: legacyWorkerDeliveryContract(
        runtime,
        messageRunId ?? legacyCoordinatorRunId,
        to
      )
    })
    // Re-read the row. A NULL incarnation on the pre-insert object would skip the currency check.
    if (!refusal && isDispatchMutationMessageType(msg.type)) {
      const currentDispatch = dispatch
        ? (db.getDispatchContextById(dispatch.id) ?? dispatch)
        : dispatch
      refusal = lifecycleRefusal({
        db,
        dispatch: currentDispatch,
        from,
        paneKey: senderPaneKey,
        processIncarnation,
        taskId: parseMessageTaskId(payload),
        coordinatorMutation: msg.type === 'escalation' || msg.type === 'decision_gate',
        workerReport: msg.type === 'worker_done'
      })
    }
    if (msg.type === 'heartbeat' && senderDispatchId && (refusal || uncertainHeartbeat)) {
      recordMessageSenderDispatch(db, msg.id, senderDispatchId)
    }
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
        runtime.notifyMessageArrived(msg.to_handle, msg.type)
      )
    }
    const receipt = withReportWarnings({ message: exposeMessage(msg) })
    const publication = prepareSentSessionRequest(runtime, msg.to_handle, sentSessionRequest, msg)
    const staged = stageSentSessionRequest(db, mutationReceiptKey, publication)
    const notify = () => runtime.notifyMessageArrived(msg.to_handle, msg.type)
    return {
      ...recordReceiptForPostCommitNudge(recordMutationReceipt, receipt, () =>
        staged ? staged.notify(notify) : notify()
      ),
      finishPublication: staged?.finish,
      notificationId: publication?.messageId
    }
  }
  if (messageType === 'worker_done') {
    markWorkerDoneMutationEffectFree?.()
  }
  // Keep Dispatch authority current until actionable mail commits, then wake the Run.
  const committed =
    messageType === 'worker_done' || messageType === 'heartbeat' || coordinatorMutation
      ? db.commitWorkerDoneMessageMutation(() => commitMessage(true))
      : commitMessage(false)
  if (params.interrupt) {
    // The Stop binds to the Dispatch the sender named; routing may have moved the mail elsewhere.
    const interrupt = interruptWorkerTurnAndNudge(
      db,
      to,
      committed.nudge,
      (nudge) =>
        runtime.interruptTerminalWorkerAndNudge(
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
