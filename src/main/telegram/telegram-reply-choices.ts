// `orca bot reply --choice` in Telegram: buttons under a reply, whose label comes back as its presser's message.
import { CONNECTOR_REPLY_CHOICE_MAX_CHARS } from '#shared/connector-action-contract'
import { choiceNote } from '../connector-cloud/connector-delivery-notes'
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
export const choicesToken = (deliveryId: string) => deliveryId.slice(deliveryId.indexOf(':') + 1)

const keyboardOf = (token: string, labels: readonly string[]) =>
  buildPromptKeyboard(
    token,
    labels.map((label) => ({ id: label, label })),
    false,
    // With the check mark.
    CONNECTOR_REPLY_CHOICE_MAX_CHARS + 2
  )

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
      // A group that moved keeps its conversation, but has the question under its new id.
      target: { ...target, chatId: chat.id },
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
