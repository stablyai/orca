// Sends a reply with buttons through the outbox; telegram-reply-choices takes their presses.
import { redactPostText } from '#shared/connectors/connector-post-redaction'
import {
  wakeReplyDrainers,
  type ReplyDrainers
} from '../external-conversations/connector-replies-filled'
import {
  localPostRefusal,
  localReplyDeliveryId,
  queueLocalReply
} from '../external-conversations/local-connector-replies'
import type { LocalChatActionRuntime } from '../local-connectors/chat-actions'
import { localReplyJournal } from '../local-connectors/disconnect-replies'
import { resolveTelegramHost } from './telegram-action-refs'
import { parseTelegramConversationExternalId } from './telegram-addressing'
import { choicesToken } from './telegram-reply-choices'

/** Saves the buttons, then the reply they go under, which the outbox posts; why Telegram refused it, or null. */
export async function sendTelegramChoices(
  runtime: LocalChatActionRuntime & ReplyDrainers,
  reply: Parameters<typeof queueLocalReply>[1],
  choices: readonly string[]
): Promise<string | null> {
  const host = await resolveTelegramHost(runtime)
  const target = parseTelegramConversationExternalId(reply.key.externalId)
  if (!host || !target) {
    return "Nothing was posted: this bot's Telegram isn't connected."
  }
  const { stateStore } = host
  const deliveryId = localReplyDeliveryId(reply)
  const token = choicesToken(deliveryId)
  // The same reply asked again keeps its buttons, and what was chosen.
  if (!stateStore.replyChoices(target.telegramBotId, token)) {
    const labels = choices.map(redactPostText)
    const { externalId } = reply.key
    await stateStore.saveReplyChoices(target.telegramBotId, token, { externalId, labels })
    await stateStore.flush()
  }
  await queueLocalReply(localReplyJournal(), reply)
  const refusal = localPostRefusal(deliveryId)
  wakeReplyDrainers(runtime)
  return refusal
}
