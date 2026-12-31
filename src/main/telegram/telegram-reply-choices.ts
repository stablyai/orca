import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { refused } from '../external-conversations/external-conversation-types'
import { localThreadMuted } from '../local-connectors/admission'
import {
  isPrivateTelegramChatId,
  telegramReplyAccount,
  type TelegramRoutedCallback
} from './telegram-addressing'
import { TelegramApiError } from './telegram-api-types'
import type { TelegramBotApiClient } from './telegram-bot-api'
import type { TelegramReplyChoice } from './telegram-state-codec'
import type { TelegramStateStore } from './telegram-state-store'

export async function showReplyChoices(client: TelegramBotApiClient, choice: TelegramReplyChoice) {
  const { chatId, messageId, token, labels, selected } = choice
  const inline_keyboard =
    selected === undefined
      ? labels.map((text, i) => [{ text, callback_data: `p:${token}:${i}` }])
      : [[{ text: `✓ ${labels[selected]}`, callback_data: `p:${token}:${selected}` }]]
  try {
    await client.editMessageReplyMarkup(chatId, messageId, { inline_keyboard })
  } catch (error) {
    if (!(
      error instanceof TelegramApiError && /message is not modified/i.test(error.description)
    )) {
      throw error
    }
  }
}

export function callbackAsker(cb: TelegramRoutedCallback, chatId: number, text: string) {
  return {
    userId: cb.senderId,
    name: cb.senderName,
    role: cb.role === 'owner' ? ('owner' as const) : ('member' as const),
    place: {
      kind: isPrivateTelegramChatId(chatId)
        ? ('direct_message' as const)
        : ('group_message' as const),
      id: cb.query.message?.chat.title ?? `@${cb.botRef.botUsername}`
    },
    text,
    context: []
  }
}

export async function answerReplyChoice(
  params: {
    cb: TelegramRoutedCallback
    seam: ExternalConversationSeam | null
    host: () => ExternalConversationHost
    client: TelegramBotApiClient
    stateStore?: TelegramStateStore
    answering: Set<string>
  },
  answer: (text?: string, alert?: boolean) => Promise<unknown>
): Promise<void> {
  const { cb, seam, host, client, stateStore, answering } = params
  const { telegramBotId, installationId } = cb.botRef
  const msg = cb.query.message
  const index = cb.optionIndex ?? -1
  const stale = 'This question is no longer open. Reply in the chat instead.'
  if (!stateStore || !seam || !msg || msg.forward_origin) {
    await answer(stale, true)
    return
  }
  await stateStore.load()
  const saved = stateStore.findReplyChoice(telegramBotId, cb.token)
  const choice = saved?.[1].choice
  const text = choice?.labels[index]
  if (
    !saved ||
    !choice ||
    !text ||
    choice.botId !== cb.bot.id ||
    choice.bindingId !== installationId ||
    choice.chatId !== msg.chat.id ||
    choice.messageId !== msg.message_id ||
    cb.query.data !== `p:${cb.token}:${index}`
  ) {
    await answer(stale, true)
    return
  }
  if (answering.has(cb.token)) {
    await answer('An answer is being sent.')
    return
  }
  answering.add(cb.token)
  try {
    if (choice.selected !== undefined) {
      await answer('Already answered.')
      await showReplyChoices(client, choice)
      return
    }
    const key = { source: 'telegram' as const, externalId: choice.externalId }
    const deliveryId = `tg-choice:${cb.token}`
    const save = async (next: TelegramReplyChoice) => {
      await stateStore.saveAnswerProgress(telegramBotId, saved[0], { ...saved[1], choice: next })
      await stateStore.flush()
    }
    // A missing receipt can mean a crash after admission or eviction, not permission to resend.
    const pending = choice.pending ?? { index, queryId: cb.query.id }
    if (!choice.pending) {
      try {
        await save({ ...choice, pending })
      } catch (error) {
        await stateStore.saveAnswerProgress(telegramBotId, saved[0], saved[1])
        throw error
      }
    }
    const asker = callbackAsker(cb, msg.chat.id, text)
    const send = () =>
      seam.send(
        host(),
        key,
        deliveryId,
        {
          text,
          asker,
          choice: { postId: cb.token, index },
          reply: { account: telegramReplyAccount(telegramBotId), bindingId: installationId }
        },
        async () =>
          seam.linkedChat(key, cb.bot.id)?.sessionId === choice.sessionId && !localThreadMuted(key)
            ? asker
            : refused('chat_gone')
      )
    const result = choice.pending ? await seam.receipts.recorded(key, deliveryId) : await send()
    if (result?.outcome !== 'accepted') {
      if (!choice.pending && result?.outcome === 'refused') {
        await save(choice)
      }
      await answer(
        result?.outcome !== 'refused'
          ? 'Delivery uncertain. Check the chat before trying again.'
          : 'Could not send your answer. Reply in the chat instead.',
        true
      )
      return
    }
    const selected = { ...choice, pending: undefined, selected: pending.index }
    await save(selected)
    await answer(pending.queryId === cb.query.id ? undefined : 'Already answered.')
    await showReplyChoices(client, selected)
  } catch (error) {
    await answer('Could not confirm your answer. Check the chat before trying again.', true)
    throw error
  } finally {
    answering.delete(cb.token)
  }
}
