// `orca bot reply --choice` in Telegram: buttons under a reply, whose label comes back as its presser's message.
import { CONNECTOR_REPLY_CHOICE_MAX_CHARS } from '#shared/connector-action-contract'
import {
  isPrivateTelegramChatId,
  parseTelegramConversationExternalId,
  type TelegramConversationTarget,
  type TelegramDispatchOutcome,
  type TelegramRoutedCallback,
  type TelegramRoutedMessage
} from './telegram-addressing'
import type { TelegramInlineKeyboardMarkup, TelegramMessage } from './telegram-api-types'
import type { TelegramBotApiClient } from './telegram-bot-api'
import { buildPromptKeyboard } from './telegram-prompt-format'
import type { TelegramStateStore } from './telegram-state-store'

/** Names the reply in its buttons, within Telegram's 64 bytes. */
export const choicesToken = (deliveryId: string) => deliveryId.slice(deliveryId.indexOf(':') + 1)

const keyboardOf = (token: string, labels: readonly string[]) =>
  buildPromptKeyboard(
    token,
    labels.map((label) => ({ id: label, label })),
    false,
    'c',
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

export const CHOICE_NOT_TAKEN = 'Couldn’t take this just now. Try again in a moment.'

const CHOICE_UNCONFIRMED =
  'Couldn’t confirm that the answer reached the bot. If it doesn’t respond, write your answer in the chat.'

const isPostedIn = (
  message: TelegramMessage,
  target: TelegramConversationTarget,
  stateStore: TelegramStateStore
): boolean =>
  stateStore.chatIds(target.telegramBotId, target.chatId).includes(message.chat.id) &&
  (target.kind !== 'topic' || message.message_thread_id === target.threadId)

/** The first press that is taken answers; one that is refused leaves the buttons open. */
export async function pressTelegramChoice(p: {
  cb: TelegramRoutedCallback
  seam: unknown
  client: TelegramBotApiClient
  stateStore: TelegramStateStore
  answering: Set<string>
  answer: (text?: string, showAlert?: boolean) => Promise<unknown>
  dispatch: (message: TelegramRoutedMessage) => Promise<TelegramDispatchOutcome>
}): Promise<void> {
  const { cb, client, stateStore, answering } = p
  const { bot, botRef, token, query, senderId, senderName } = cb
  const { message } = query
  const saved = stateStore.replyChoices(botRef.telegramBotId, token)
  const chosen = cb.optionIndex ?? -1
  const label = saved?.labels[chosen]
  const target = saved && parseTelegramConversationExternalId(saved.externalId)
  // Telegram dates a message it no longer shows the bot 0, and leaves its words out.
  if (!message?.date || !label || !target || !isPostedIn(message, target, stateStore)) {
    await p.answer('These choices have expired; write your answer in the chat instead.', true)
    return
  }
  if (saved.unconfirmed) {
    await p.answer(CHOICE_UNCONFIRMED, true)
    return
  }
  if (saved.chosen !== undefined) {
    await p.answer('Already answered.')
    return
  }
  if (answering.has(token)) {
    await p.answer('Another answer is on its way to the bot.')
    return
  }
  if (!p.seam) {
    await p.answer(CHOICE_NOT_TAKEN, true)
    return
  }
  answering.add(token)
  try {
    await p.answer()
    const { message_id, chat, date } = message
    const outcome = await p.dispatch({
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
      choiceNote: saved.note
    })
    if (outcome === 'refused') {
      return
    }
    if (outcome === 'unknown') {
      await stateStore.saveReplyChoices(botRef.telegramBotId, token, {
        ...saved,
        unconfirmed: true
      })
      await stateStore.flush().catch(() => undefined)
      await client
        .sendMessage({
          chatId: chat.id,
          text: CHOICE_UNCONFIRMED,
          messageThreadId: target.threadId,
          replyToMessageId: message_id
        })
        .catch(() => undefined)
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
