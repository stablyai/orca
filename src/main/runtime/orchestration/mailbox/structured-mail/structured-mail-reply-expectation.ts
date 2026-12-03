// Whether a chat's final message for mail reaches anyone. Agent and item mail are answered by reply
// or item comment, so the final message stays in Orca; only another bot's answer the reader must
// pass on carries it further. Mail answering a connector thread's ask is judged by its turn.
import type { MailSourceMessage } from './structured-mail-sender-evidence'

/** An answer the reply path marked as passed on, or that names no place (a paired computer's or an
 *  older build's answer), which keeps the reply check. */
function passesAnswerOn(message: MailSourceMessage): boolean {
  let payload: unknown
  try {
    payload = message.payload ? JSON.parse(message.payload) : null
  } catch {
    return false
  }
  return (
    typeof payload === 'object' &&
    payload !== null &&
    'botAnswer' in payload &&
    !('answerStaysInOrca' in payload && payload.answerStaysInOrca === true)
  )
}

/** The notice field for mail none of whose messages is an answer to pass on; empty otherwise. */
export function structuredMailReplyExpectation(batch: readonly MailSourceMessage[]): {
  replyExpected?: false
} {
  return batch.length > 0 && !batch.some(passesAnswerOn) ? { replyExpected: false } : {}
}
