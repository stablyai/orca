// Whether a chat must answer mail in its final message: normal-priority status notices ask nothing,
// every other kind may. An owner's item comment rides item mail as status but is a person's question.
import { BOT_ITEM_MAIL_SENDER } from '../../../../../shared/bots/items/bot-item-mail-sender'
import type { MailSourceMessage } from './structured-mail-sender-evidence'

function carriesItemComment(payload: string | null): boolean {
  let parsed: unknown
  try {
    parsed = payload ? JSON.parse(payload) : null
  } catch {
    // Unreadable item mail keeps the reply check rather than risk hiding a question.
    return true
  }
  const items =
    parsed && typeof parsed === 'object' && 'botItems' in parsed ? parsed.botItems : null
  return (
    !Array.isArray(items) ||
    items.some(
      (item: unknown) =>
        !item || typeof item !== 'object' || !('kind' in item) || item.kind === 'commented'
    )
  )
}

function needsNoReply(message: MailSourceMessage): boolean {
  return (
    message.type === 'status' &&
    // A row read without its priority keeps the reply check.
    message.priority === 'normal' &&
    (message.from_handle !== BOT_ITEM_MAIL_SENDER || !carriesItemComment(message.payload))
  )
}

/** The notice field for mail whose every message is a status notice; empty otherwise. */
export function structuredMailReplyExpectation(batch: readonly MailSourceMessage[]): {
  replyExpected?: false
} {
  return batch.length > 0 && batch.every(needsNoReply) ? { replyExpected: false } : {}
}
