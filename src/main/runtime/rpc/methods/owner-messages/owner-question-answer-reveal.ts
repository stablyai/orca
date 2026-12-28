// A check's answer mail, read by the agent that asked: the notice the mailbox holds becomes the owner's
// answer, for that agent alone and only as it proves itself on this read.
import { QUESTION_MAIL_SENDER } from '#shared/owner-messages/owner-message'
import { ownAnswerOf } from '../../../orchestration/db/owner-messages/owner-answer-reveal'
import type { OrchestrationDb } from '../../../orchestration/db/orchestration-db'
import { verifiedAgentOf } from './owner-message-author'
import type { RpcContext } from '../../core'

type ReceiptLike = { id?: unknown; from_handle?: unknown; from?: unknown; body?: unknown }

const fromOrca = (message: ReceiptLike) =>
  (message.from_handle ?? message.from) === QUESTION_MAIL_SENDER

export async function revealOwnAnswers<T>(
  context: Pick<
    RpcContext,
    'runtime' | 'caller' | 'orchestrationCaller' | 'orchestrationCompatibilityEvidence'
  >,
  db: OrchestrationDb,
  result: T,
  callerPid: number | undefined
): Promise<T> {
  if (typeof result !== 'object' || result === null || !('messages' in result)) {
    return result
  }
  const { messages } = result
  if (!Array.isArray(messages) || !messages.some(fromOrca)) {
    return result
  }
  const reader = await verifiedAgentOf(context, callerPid)
  if (!reader) {
    return result
  }
  let formatted =
    'formatted' in result && typeof result.formatted === 'string' ? result.formatted : undefined
  const read: string[] = []
  const shown = messages.map((message: ReceiptLike) => {
    const own =
      fromOrca(message) && typeof message.id === 'string'
        ? ownAnswerOf(db, message.id, reader)
        : null
    if (!own) {
      return message
    }
    read.push(own.questionId)
    // A callback, so `$&` and the like in the answer stay as typed.
    formatted = formatted?.replace(own.notice, () => own.body)
    return { ...message, body: own.body }
  })
  if (read.length > 0) {
    db.ownerQuestionAnswers.noteRead(read)
  }
  return { ...result, messages: shown, ...(formatted === undefined ? {} : { formatted }) }
}
