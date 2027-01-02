// Outbound Telegram delivery (HTML chunking, reply.md, inline buttons) and callback helpers.
import { botPausedSentence } from '#shared/connectors/connector-failure-copy'
import { redactPostText } from '#shared/connectors/connector-post-redaction'
import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { localItemCards, parseBotItemCardKey } from '../bots/items/bot-item-local-cards'
import {
  promptCardPressed,
  type ConnectorPromptCards
} from '../external-conversations/connector-prompt-cards'
import { canActOnLocalConversation, refusedText } from '../local-connectors/sender-role'
import type { StopTarget } from '../local-connectors/turn-ui'
import {
  isPrivateTelegramChatId,
  telegramConversationExternalId,
  telegramReplyAccount,
  type TelegramDispatchOutcome,
  type TelegramRoutedCallback,
  type TelegramRoutedMessage
} from './telegram-addressing'
import type { TelegramMessage } from './telegram-api-types'
import {
  cutTelegramPrompt,
  promptWithStatus,
  retireTelegramPrompts,
  telegramItemCardRef,
  type PendingTelegramPrompt
} from './telegram-prompt-format'
import type { TelegramBotApiClient } from './telegram-bot-api'
import { TELEGRAM_MAX_MESSAGE_CHARS } from './telegram-format'
import { pressTelegramChoice } from './telegram-reply-choices'
import type { TelegramStateStore } from './telegram-state-store'

export {
  deliverTelegramAnswer,
  formatTelegramAnswer,
  isTelegramFileRefusedError
} from './telegram-answer-delivery'
export { telegramReplyAccount } from './telegram-addressing'
export {
  buildStopKeyboard,
  handleTelegramPromptSeamEvent,
  putTelegramItemCard,
  type PendingTelegramPrompt
} from './telegram-prompt-format'

function callbackExternalId(botId: string, msg: TelegramMessage, store?: TelegramStateStore) {
  const { id: chatId } = msg.chat
  if (isPrivateTelegramChatId(chatId)) {
    const threadId =
      msg.is_topic_message && msg.message_thread_id !== undefined && msg.message_thread_id !== 1
        ? msg.message_thread_id
        : undefined
    return telegramConversationExternalId(
      threadId !== undefined
        ? { telegramBotId: botId, chatId, kind: 'topic', threadId }
        : { telegramBotId: botId, chatId, kind: 'dm' }
    )
  }
  const chain = store?.findThreadByReply(botId, chatId, msg.message_id)?.conversationId ?? null
  if (!chain && msg.message_thread_id !== undefined) {
    return (
      store?.findThreadByTopic(botId, chatId, msg.message_thread_id)?.conversationId ??
      telegramConversationExternalId({
        telegramBotId: botId,
        chatId,
        kind: 'topic',
        threadId: msg.message_thread_id
      })
    )
  }
  return chain
}

const answerItemCard = async (cb: TelegramRoutedCallback): Promise<boolean | undefined> => {
  const { message } = cb.query
  return localItemCards()?.answer({
    key: cb.token,
    index: cb.optionIndex ?? -1,
    ref: message ? telegramItemCardRef(message.chat.id, message.message_id) : '',
    account: telegramReplyAccount(cb.botRef.telegramBotId),
    botId: cb.bot.id,
    userId: cb.senderId,
    name: cb.senderName,
    role: cb.role === 'owner' ? 'owner' : 'member'
  })
}

export async function resolveTelegramCallback(params: {
  cb: TelegramRoutedCallback
  client: TelegramBotApiClient
  seam: ExternalConversationSeam | null
  host: () => ExternalConversationHost
  resolveStop: (token: string) => StopTarget | undefined
  prompts: ConnectorPromptCards<PendingTelegramPrompt>
  answering: Set<string>
  stateStore: TelegramStateStore
  dispatch: (message: TelegramRoutedMessage) => Promise<TelegramDispatchOutcome>
}): Promise<void> {
  const { cb, client, seam, host, resolveStop, prompts, answering, stateStore } = params
  const answer = (text?: string, showAlert?: boolean) =>
    // It only shows a pop-up, so the tap counts without it: Telegram takes no answer to a late one.
    client
      .answerCallbackQuery({ callbackQueryId: cb.query.id, text, showAlert })
      .catch(() => undefined)
  const allowed = canActOnLocalConversation(
    cb.bot,
    'telegram',
    cb.botRef.telegramBotId,
    cb.botRef.ownerUserId,
    cb.senderId
  )
  if (cb.action === 'stop') {
    if (!allowed) {
      await answer(refusedText('stop this'), true)
      return
    }
    const target = resolveStop(cb.token)
    if (!target || !seam) {
      await answer('No active turn to stop.')
      return
    }
    const key = { source: 'telegram' as const, externalId: target.externalId }
    // Together, so a slow answer doesn't let the Stop reach newer work.
    await Promise.all([
      answer('Stopping…'),
      seam.cancel(host(), key, `tg-stop:${cb.query.id}`, target.turnId)
    ])
    return
  }
  if (cb.bot.paused) {
    await answer(botPausedSentence(cb.bot.name, cb.role === 'owner'), true)
    return
  }
  if (!allowed) {
    await answer(refusedText('answer'), true)
    return
  }
  if (cb.action === 'choice') {
    await pressTelegramChoice({ ...params, answer })
    return
  }
  if (parseBotItemCardKey(cb.token)) {
    await answer((await answerItemCard(cb)) ? undefined : 'This prompt is no longer pending.')
    return
  }
  const pending = prompts.find(cb.token)
  if (!pending || answering.has(cb.token)) {
    const closed = 'This prompt is no longer pending.'
    if (answering.has(cb.token) || prompts.isSettled(cb.token)) {
      await answer(answering.has(cb.token) ? undefined : closed)
      return
    }
    const msg = cb.query.message
    // A card from before masking still shows its token.
    const shown = redactPostText(msg?.text ?? '')
    const extId = msg ? callbackExternalId(cb.botRef.telegramBotId, msg, stateStore) : null
    const open =
      extId && shown
        ? await seam
            ?.openAsyncQuestion?.(host(), { source: 'telegram', externalId: extId })
            .catch(() => null)
        : null
    const asked = open ? (open.header ? `${open.header}\n\n${open.text}` : open.text) : ''
    // Up to v1.4.324 a long question was cut without a line that says so.
    const cuts = [cutTelegramPrompt(asked), sliceAtCodeUnitLimit(asked, TELEGRAM_MAX_MESSAGE_CHARS)]
    const status =
      open && cuts.some((cut) => cut.trim() === shown.trim())
        ? 'A question is still open. Reply in this chat to answer it.'
        : closed
    await answer(status)
    prompts.markSettled(cb.token)
    if (msg && shown && !shown.endsWith(status)) {
      await client
        .editMessageText({
          chatId: msg.chat.id,
          messageId: msg.message_id,
          text: promptWithStatus(shown, status),
          parseMode: 'HTML'
        })
        .catch(() => undefined)
    }
    return
  }
  const opt = pending.options[cb.optionIndex ?? -1]
  if (!opt) {
    await answer('Invalid option.')
    return
  }
  // Held while submitting so a double tap is not sent twice.
  answering.add(cb.token)
  const key = { source: 'telegram' as const, externalId: pending.externalId }
  const answerMeta = {
    deliveryId: `tg-answer:${cb.query.id}`,
    asker: {
      userId: cb.senderId,
      name: cb.senderName,
      role: cb.role === 'owner' ? ('owner' as const) : ('member' as const),
      place: {
        kind: isPrivateTelegramChatId(pending.chatId)
          ? ('direct_message' as const)
          : ('group_message' as const),
        id: cb.query.message?.chat.title ?? `@${cb.botRef.botUsername}`
      },
      text: opt.label,
      context: []
    },
    reply: {
      account: telegramReplyAccount(cb.botRef.telegramBotId),
      ...(cb.botRef.installationId ? { bindingId: cb.botRef.installationId } : {})
    }
  }
  const result = await answer()
    .then(() => seam?.answer(host(), key, pending.promptId, opt.id, answerMeta))
    .catch(() => undefined)
    .finally(() => answering.delete(cb.token))
  if (result?.outcome === 'refused' && result.reason === 'prompt_not_pending') {
    if (prompts.drop(pending)) {
      await retireTelegramPrompts(client, [pending], { kind: 'closed' })
    }
    return
  }
  if (result?.outcome !== 'accepted') {
    return
  }
  prompts.drop(pending)
  const text = promptWithStatus(
    pending.promptText,
    promptCardPressed(opt.label, cb.senderName, pending.isApproval)
  )
  const { chatId, messageId } = pending
  await client.editMessageText({ chatId, messageId, text, parseMode: 'HTML' }).catch(() => {})
}
