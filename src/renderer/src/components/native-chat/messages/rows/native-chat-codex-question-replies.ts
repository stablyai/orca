import { parseJsonOrNull } from '#shared/json/parse-json-or-null'
import { isPlainRecord } from '#shared/validation/plain-record'

const OPEN = '<send_user_message_question_reply>'
const CLOSE = '</send_user_message_question_reply>'

type QuestionReply = { question: string; answer: string }

/** Codex saves a batch of answers as one user message. Never hide part of an unfamiliar payload. */
export function parseCodexQuestionReplies(text: string): QuestionReply[] | null {
  const body = text.trim()
  if (!body.startsWith(OPEN) || !body.endsWith(CLOSE)) {
    return null
  }
  const items = parseJsonOrNull(body.slice(OPEN.length, -CLOSE.length))
  if (!Array.isArray(items) || items.length === 0) {
    return null
  }
  const replies: QuestionReply[] = []
  for (const item of items) {
    if (!isPlainRecord(item)) {
      return null
    }
    const { question, answer } = item
    if (
      typeof question !== 'string' ||
      !question.trim() ||
      typeof answer !== 'string' ||
      !answer.trim() ||
      ('questionItemId' in item && typeof item.questionItemId !== 'string') ||
      Object.keys(item).some(
        (key) => key !== 'question' && key !== 'answer' && key !== 'questionItemId'
      )
    ) {
      return null
    }
    replies.push({ question, answer })
  }
  return replies
}
