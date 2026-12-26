import type { RpcContext } from '../../../core'
import { readMessageSenderDispatch } from '../../../../orchestration/db/messages/message-sender-dispatch'
import { generateId } from '../../../../orchestration/db/generated-id'
import { peerQuestionNoticeIdPrefix } from '../../../../orchestration/db/questions/question-threads'
import { recordReceiptForPostCommitNudge } from './mutation-replay-nudge'
import { exposeMessage } from './mailbox-message-receipt'
import { resolveRunBoundDispatchRecipient } from './recipient-routing'
import { questionNoticeRequestId } from './remote-ask-notices'
import { armStrandedDispatchMailCheck } from './send-delivery-hold'

/** Only the coordinator's automatic request uses this key; forwarded user sends have their own namespace. */
export function peerQuestionNotice(
  params: { to?: string; type?: string; threadId?: string },
  { orchestrationCaller: caller, orchestrationMutation }: RpcContext
) {
  if (
    caller?.kind === 'peer' &&
    params.type === 'status' &&
    params.to?.startsWith('dispatch:') &&
    params.threadId &&
    orchestrationMutation?.requestId === questionNoticeRequestId(params.threadId)
  ) {
    return { caller, questionId: params.threadId, dispatchId: params.to.slice('dispatch:'.length) }
  }
  return undefined
}

/** A paired coordinator's automatic notice addresses the original asker, even if the worker has since taken another task. */
export function receivePeerQuestionNotice(
  params: { to?: string; type?: string; threadId?: string; subject: string; body?: string },
  context: RpcContext
) {
  const notice = peerQuestionNotice(params, context)
  if (!notice) {
    return undefined
  }
  const { caller, questionId } = notice
  const { runtime, recordMutationReceipt } = context
  const db = runtime.getOrchestrationDb()
  const committed = db.messages.commitMessageMutation(() => {
    const question = db.questions.getQuestionRaw(questionId)
    const dispatchId =
      question?.dispatch_id ?? readMessageSenderDispatch(db, questionId)?.dispatchId
    const dispatch = dispatchId ? db.dispatches.getDispatchContextById(dispatchId) : undefined
    const original = db.inbox.getMessageById(questionId)
    if (
      original?.type !== 'question' ||
      original.run_id !== caller.peerRun.run_id ||
      !dispatch ||
      dispatch.run_id !== caller.peerRun.run_id ||
      notice.dispatchId !== dispatch.id ||
      (dispatch.status !== 'pending' && dispatch.status !== 'dispatched') ||
      (question && question.status !== 'pending')
    ) {
      const expired = { expired: true }
      recordMutationReceipt?.(expired)
      return { receipt: expired, nudge: undefined }
    }
    const runBound = resolveRunBoundDispatchRecipient(runtime, db, dispatch.id)
    const message = db.messages.insertMessage({
      id: generateId(peerQuestionNoticeIdPrefix(dispatch.id)),
      from: caller.address,
      to: runBound?.to ?? `dispatch:${dispatch.id}`,
      type: 'status',
      subject: params.subject,
      body: params.body,
      threadId: questionId,
      replyTo: questionId,
      runId: runBound?.runId ?? dispatch.run_id
    })
    return recordReceiptForPostCommitNudge(
      recordMutationReceipt,
      { message: exposeMessage(message) },
      () => {
        const takenByWaiter = runtime.hasMessageWaiterFor(message.to_handle, message.type)
        runtime.notifyMessageArrived(message.to_handle, message.type)
        if (!takenByWaiter) {
          armStrandedDispatchMailCheck(runtime, db, message.to_handle, message.id)
        }
      }
    )
  })
  committed.nudge?.()
  return committed.receipt
}
