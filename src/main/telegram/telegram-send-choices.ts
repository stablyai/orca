// Sends a reply with buttons through the outbox; telegram-reply-choices takes their presses.
import type { Bot } from '#shared/bot-types'
import { redactPostText } from '#shared/connectors/connector-post-redaction'
import { unwrapLocalLinks } from '#shared/markdown/unwrap-local-links'
import { choiceNote } from '../connector-cloud/connector-delivery-notes'
import { connectorPostAttempts } from '../external-conversations/connector-post-attempts'
import {
  wakeReplyDrainers,
  type ReplyDrainers
} from '../external-conversations/connector-replies-filled'
import {
  localPostRefusal,
  localPostsSettled,
  localReplyDeliveryId,
  queueLocalReply
} from '../external-conversations/local-connector-replies'
import type { LocalChatActionRuntime } from '../local-connectors/chat-actions'
import { localReplyJournal } from '../local-connectors/disconnect-replies'
import { resolveTelegramHost, telegramLinkProblem } from './telegram-action-refs'
import { parseTelegramConversationExternalId } from './telegram-addressing'
import { choicesToken } from './telegram-reply-choices'

/** Saves the buttons, then the reply they go under, which the outbox posts. Asked again: only whether it did. */
export async function sendTelegramChoices(
  runtime: LocalChatActionRuntime & ReplyDrainers,
  bot: Bot,
  reply: Parameters<typeof queueLocalReply>[1],
  choices: readonly string[]
): Promise<{ refused?: string; queued?: true }> {
  const host = await resolveTelegramHost(runtime)
  const target = parseTelegramConversationExternalId(reply.key.externalId)
  const notConnected = "this bot's Telegram isn't connected."
  if (!target || !host) {
    return { refused: `Nothing was posted: ${notConnected}` }
  }
  const { stateStore } = host
  const deliveryId = localReplyDeliveryId(reply)
  const token = choicesToken(deliveryId)
  const { externalId } = reply.key
  const outcome = (refused: string | null) =>
    refused
      ? { refused }
      : stateStore.getAnswerProgress(target.telegramBotId, `${externalId}\0${deliveryId}`)?.posted
        ? {}
        : { queued: true as const }
  if (connectorPostAttempts.tried(reply.paneKey, reply.replyId)) {
    return outcome(null)
  }
  // It could still send, but would never hear a press.
  const problem = telegramLinkProblem(host, bot, target.telegramBotId)
  if (problem) {
    return { refused: `Nothing was posted: ${problem.text ?? notConnected}` }
  }
  const labels = choices.map(redactPostText)
  await stateStore.saveReplyChoices(target.telegramBotId, token, {
    externalId,
    labels,
    note: choiceNote(redactPostText(unwrapLocalLinks(reply.text)))
  })
  await stateStore.flush()
  // Before it is queued: a drain already running can post it at once.
  const refusal = localPostRefusal(deliveryId)
  try {
    await queueLocalReply(localReplyJournal(), reply)
  } catch (error) {
    localPostsSettled([deliveryId], null)
    throw error
  }
  wakeReplyDrainers(runtime)
  return outcome(await refusal)
}
