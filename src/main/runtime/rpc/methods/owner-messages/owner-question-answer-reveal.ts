import { QUESTION_MAIL_SENDER } from '#shared/owner-messages/owner-message'
import { ownAnswerOf } from '../../../orchestration/db/owner-messages/owner-answer-reveal'
import type { OrchestrationDb } from '../../../orchestration/db/orchestration-db'
import { verifiedAgentOf } from './owner-message-author'
import type { RpcContext } from '../../core'

type ReceiptLike = { id?: unknown; from_handle?: unknown; from?: unknown; body?: unknown }

const BANNER = '──── From: '
const fromOrca = (message: ReceiptLike) =>
  (message.from_handle ?? message.from) === QUESTION_MAIL_SENDER

/** Only inside a banner from orca:questions, so another sender's mail quoting the notice stays as sent. */
function revealInBanner(formatted: string, notice: string, body: string): string {
  for (let at = formatted.indexOf(notice); at >= 0; at = formatted.indexOf(notice, at + 1)) {
    const banner = formatted.lastIndexOf(BANNER, at)
    const header = banner === -1 ? '' : formatted.slice(banner, formatted.indexOf('\n', banner))
    if (header.includes(`(${QUESTION_MAIL_SENDER})`)) {
      return formatted.slice(0, at) + body + formatted.slice(at + notice.length)
    }
  }
  return formatted
}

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
        ? ownAnswerOf(db, message.id, reader.author)
        : null
    if (!own) {
      return message
    }
    read.push(own.questionId)
    formatted =
      formatted === undefined ? undefined : revealInBanner(formatted, own.notice, own.body)
    return { ...message, body: own.body }
  })
  if (read.length > 0) {
    db.ownerQuestionAnswers.noteRead(read)
  }
  return { ...result, messages: shown, ...(formatted === undefined ? {} : { formatted }) }
}
