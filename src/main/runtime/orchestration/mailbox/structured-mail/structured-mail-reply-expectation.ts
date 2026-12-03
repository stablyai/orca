// Whether a chat's final message for mail reaches anyone. Agent and item mail are answered by reply
// or item comment, so the final message stays in Orca; only another bot's answer the reader must
// pass on or finish a job with carries it further. A thread ask's answer is judged by its turn.
import type { MailSourceMessage } from './structured-mail-sender-evidence'

/** Mail Orca cannot read, or a bot answer not marked as staying in Orca, keeps the reply check. */
function owesReply(message: MailSourceMessage): boolean {
  let payload: unknown
  try {
    payload = message.payload ? JSON.parse(message.payload) : null
  } catch {
    return true
  }
  return (
    typeof payload === 'object' &&
    payload !== null &&
    'botAnswer' in payload &&
    !('answerStaysInOrca' in payload && payload.answerStaysInOrca === true)
  )
}

/** The notice field for mail none of whose messages owes a reply; empty otherwise. */
export function structuredMailReplyExpectation(batch: readonly MailSourceMessage[]): {
  replyExpected?: false
} {
  return batch.length > 0 && !batch.some(owesReply) ? { replyExpected: false } : {}
}
