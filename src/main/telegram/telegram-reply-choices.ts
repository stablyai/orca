// `orca bot reply --choice` in Telegram: buttons under a reply, whose label comes back as its presser's message.
import { redactPostText } from '#shared/connectors/connector-post-redaction'
import { choiceNote } from '../connector-cloud/connector-delivery-notes'
import {
  LOCAL_REPORT_DELIVERY_PREFIX,
  localPostRefusal,
  localReplyDeliveryId,
  queueLocalReply
} from '../external-conversations/local-connector-replies'
import {
  wakeReplyDrainers,
  type ReplyDrainers
} from '../external-conversations/connector-replies-filled'
import type { LocalChatActionRuntime } from '../local-connectors/chat-actions'
import { localReplyJournal } from '../local-connectors/disconnect-replies'
import { resolveTelegramHost } from './telegram-action-refs'
import {
  isPrivateTelegramChatId,
  parseTelegramConversationExternalId,
  type TelegramRoutedCallback,
  type TelegramRoutedMessage
} from './telegram-addressing'
import type { TelegramInlineKeyboardMarkup } from './telegram-api-types'
import type { TelegramBotApiClient } from './telegram-bot-api'
import { buildPromptKeyboard } from './telegram-prompt-format'
import type { TelegramReplyChoices } from './telegram-state-codec'
import type { TelegramStateStore } from './telegram-state-store'

/** Names the reply in its buttons, within Telegram's 64 bytes. */
const choicesToken = (deliveryId: string) => deliveryId.replace(LOCAL_REPORT_DELIVERY_PREFIX, '')

const keyboardOf = (token: string, labels: readonly string[]) =>
  buildPromptKeyboard(
    token,
    labels.map((label) => ({ id: label, label })),
    false
  )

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
  await stateStore.saveReplyChoices(target.telegramBotId, choicesToken(deliveryId), {
    externalId: reply.key.externalId,
    labels: choices.map(redactPostText)
  })
  await stateStore.flush()
  await queueLocalReply(localReplyJournal(), reply)
  const refusal = localPostRefusal(deliveryId)
  wakeReplyDrainers(runtime)
  return refusal
}

export function telegramChoicesKeyboard(
  stateStore: TelegramStateStore,
  telegramBotId: string,
  deliveryId: string
): TelegramInlineKeyboardMarkup | undefined {
  const token = choicesToken(deliveryId)
  const saved = stateStore.replyChoices(telegramBotId, token)
  return saved && keyboardOf(token, saved.labels)
}

/** The first press that is taken answers; one that is refused leaves the buttons open. */
export async function pressTelegramChoice(p: {
  cb: TelegramRoutedCallback
  saved: TelegramReplyChoices
  client: TelegramBotApiClient
  stateStore: TelegramStateStore
  answering: Set<string>
  answer: (text?: string) => Promise<unknown>
  dispatch: (message: TelegramRoutedMessage) => Promise<boolean>
}): Promise<void> {
  const { cb, saved, client, stateStore, answering } = p
  const { bot, botRef, token, query, senderId, senderName } = cb
  const { message } = query
  const chosen = cb.optionIndex ?? -1
  const label = saved.labels[chosen]
  const target = parseTelegramConversationExternalId(saved.externalId)
  if (!message || !label || !target) {
    await p.answer('Invalid option.')
    return
  }
  if (saved.chosen !== undefined || answering.has(token)) {
    await p.answer('Already answered.')
    return
  }
  answering.add(token)
  try {
    await p.answer()
    const { message_id, chat, date } = message
    const taken = await p.dispatch({
      kind: 'message',
      bot,
      botRef,
      message: { message_id, chat, date, from: query.from, text: label },
      externalId: saved.externalId,
      target,
      text: label,
      senderId,
      senderName,
      role: cb.role === 'owner' ? 'owner' : 'member',
      isDm: isPrivateTelegramChatId(chat.id),
      isNewThread: false,
      context: [],
      choiceNote: choiceNote(message.text ?? '')
    })
    if (!taken) {
      return
    }
    await stateStore.saveReplyChoices(botRef.telegramBotId, token, { ...saved, chosen })
    await stateStore.flush().catch(() => undefined)
    await client
      .editMessageReplyMarkup(chat.id, message_id, keyboardOf(token, [`✓ ${label}`]))
      .catch(() => undefined)
  } finally {
    answering.delete(token)
  }
}
