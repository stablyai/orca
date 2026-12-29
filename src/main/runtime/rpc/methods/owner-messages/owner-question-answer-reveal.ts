import { QUESTION_MAIL_SENDER } from '#shared/owner-messages/owner-message'
import { ownAnswerOf } from '../../../orchestration/db/owner-messages/owner-answer-reveal'
import type { OrchestrationDb } from '../../../orchestration/db/orchestration-db'
import { verifiedAgentOf } from './owner-message-author'
import type { RpcContext } from '../../core'

type ReceiptLike = { id?: unknown; from_handle?: unknown; from?: unknown; body?: unknown }

const BANNER = '──── From: '
const fromOrca = (message: ReceiptLike) =>
  (message.from_handle ?? message.from) === QUESTION_MAIL_SENDER

function noticeInBanner(formatted: string, notice: string): number {
  for (let at = formatted.indexOf(notice); at >= 0; at = formatted.indexOf(notice, at + 1)) {
    const banner = formatted.lastIndexOf(BANNER, at)
    const header = banner === -1 ? '' : formatted.slice(banner, formatted.indexOf('\n', banner))
    if (header.includes(`(${QUESTION_MAIL_SENDER})`)) {
      return at
    }
  }
  return -1
}

// Found in the text before any answer goes in, so an answer quoting another notice is never taken for it.
function revealInBanners(
  formatted: string,
  answers: readonly { notice: string; body: string }[]
): string {
  const found = answers
    .map((answer) => ({ ...answer, at: noticeInBanner(formatted, answer.notice) }))
    .filter(({ at }) => at >= 0)
    .sort((left, right) => right.at - left.at)
  let revealed = formatted
  for (const { at, notice, body } of found) {
    revealed = revealed.slice(0, at) + body + revealed.slice(at + notice.length)
  }
  return revealed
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
  const formatted =
    'formatted' in result && typeof result.formatted === 'string' ? result.formatted : undefined
  const read: string[] = []
  const answers: { notice: string; body: string }[] = []
  const shown = messages.map((message: ReceiptLike) => {
    const own =
      fromOrca(message) && typeof message.id === 'string'
        ? ownAnswerOf(db, message.id, reader.author)
        : null
    if (!own) {
      return message
    }
    read.push(own.questionId)
    answers.push(own)
    return { ...message, body: own.body }
  })
  if (read.length > 0) {
    db.ownerQuestionAnswers.noteRead(read)
  }
  return {
    ...result,
    messages: shown,
    ...(formatted === undefined ? {} : { formatted: revealInBanners(formatted, answers) })
  }
}
