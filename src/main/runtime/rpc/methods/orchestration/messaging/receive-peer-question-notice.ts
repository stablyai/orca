import type { RpcContext } from '../../../core'
import { readMessageSenderDispatch } from '../../../../orchestration/db/messages/message-sender-dispatch'
import { PEER_QUESTION_NOTICE_PAYLOAD } from '../../../../orchestration/db/questions/question-threads'
import { recordReceiptForPostCommitNudge } from './mutation-replay-nudge'
import { exposeMessage } from './mailbox-message-receipt'
import { questionNoticeRequestId } from './remote-ask-notices'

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
  const committed = db.commitMessageMutation(() => {
    const question = db.getQuestionRaw(questionId)
    const dispatchId =
      question?.dispatch_id ?? readMessageSenderDispatch(db, questionId)?.dispatchId
    const dispatch = dispatchId ? db.getDispatchContextById(dispatchId) : undefined
    const original = db.getMessageById(questionId)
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
    const message = db.insertMessage({
      from: caller.address,
      to: `dispatch:${dispatch.id}`,
      type: 'status',
      subject: params.subject,
      body: params.body,
      threadId: questionId,
      replyTo: questionId,
      runId: dispatch.run_id,
      payload: PEER_QUESTION_NOTICE_PAYLOAD
    })
    return recordReceiptForPostCommitNudge(
      recordMutationReceipt,
      { message: exposeMessage(message) },
      () => runtime.notifyMessageArrived(message.to_handle, message.type)
    )
  })
  committed.nudge?.()
  return committed.receipt
}
