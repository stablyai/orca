import type { RpcContext } from '../../../core'
import { generateId } from '../../../../orchestration/db/generated-id'
import { peerQuestionNoticeIdPrefix } from '../../../../orchestration/db/questions/question-threads'
import {
  deliverQuestionAnswer,
  questionAnswerWaitHandle
} from '../../../../orchestration/mailbox/questions/question-answer-delivery'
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
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const committed = db.messages.commitMessageMutation(() => {
    const question = db.questions.getQuestionRaw(questionId)
    const original = db.inbox.getQuestionAskedBy(questionId, notice.dispatchId)
    const dispatch = db.dispatches.getDispatchContextById(notice.dispatchId)
    const activeDispatch = dispatch?.status === 'pending' || dispatch?.status === 'dispatched'
    const askWaiting =
      question !== undefined &&
      runtime.parts.mail.hasMessageWaiterFor(questionAnswerWaitHandle(question), 'status')
    // A pending question on a settled Dispatch was asked after reporting; deliver only while its ask waits.
    if (
      original?.run_id !== caller.peerRun.run_id ||
      dispatch?.run_id !== caller.peerRun.run_id ||
      (question
        ? question.status !== 'pending' ||
          question.told !== null ||
          (!activeDispatch && !askWaiting)
        : !activeDispatch)
    ) {
      const expired = { expired: true as const }
      recordMutationReceipt?.(expired)
      return { receipt: expired, nudge: undefined }
    }
    if (question) {
      db.questions.markQuestionTold(questionId, 'unanswered')
    }
    // Keep the notice on dispatch:<id> while an ask waits, since waitForQuestionAnswer reads only that mailbox.
    const runBound = askWaiting
      ? undefined
      : resolveRunBoundDispatchRecipient(runtime, db, dispatch.id)
    const message = db.messages.insertMessage({
      senderUnverified: false,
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
        const takenByWaiter = question
          ? deliverQuestionAnswer(runtime, question, message.to_handle) !== null
          : (() => {
              const waiting = runtime.parts.mail.hasMessageWaiterFor(
                message.to_handle,
                message.type
              )
              runtime.parts.mail.notifyMessageArrived(message.to_handle, message.type)
              return waiting
            })()
        if (!takenByWaiter && activeDispatch) {
          armStrandedDispatchMailCheck(runtime, message.to_handle, message.id)
        }
      }
    )
  })
  committed.nudge?.()
  return committed.receipt
}
