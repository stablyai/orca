// Outbound Telegram delivery (HTML chunking, reply.md, inline buttons) and callback helpers.
import { sliceAtCodeUnitLimit } from '../../shared/text/surrogate-safe-text-slice'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import type { ConnectorPromptCards } from '../external-conversations/connector-prompt-cards'
import { canActOnLocalConversation } from '../local-connectors/sender-role'
import type { StopTarget } from '../local-connectors/turn-ui'
import {
  isPrivateTelegramChatId,
  telegramConversationExternalId,
  telegramReplyAccount,
  type TelegramRoutedCallback
} from './telegram-addressing'
import type { TelegramMessage } from './telegram-api-types'
import {
  promptWithStatus,
  retireTelegramPrompts,
  type PendingTelegramPrompt
} from './telegram-prompt-format'
import type { TelegramBotApiClient } from './telegram-bot-api'
import { TELEGRAM_MAX_MESSAGE_CHARS } from './telegram-format'
import type { TelegramStateStore } from './telegram-state-store'

export { deliverTelegramAnswer, isTelegramFileRefusedError } from './telegram-answer-delivery'
export { telegramReplyAccount } from './telegram-addressing'
export {
  buildPromptKeyboard,
  buildStopKeyboard,
  handleTelegramPromptSeamEvent,
  postTelegramPrompt,
  retireTelegramPrompts,
  type PendingTelegramPrompt
} from './telegram-prompt-format'

function callbackExternalId(botId: string, msg: TelegramMessage, store?: TelegramStateStore) {
  const { id: chatId } = msg.chat
  if (isPrivateTelegramChatId(chatId)) {
    return telegramConversationExternalId({ telegramBotId: botId, chatId, kind: 'dm' })
  }
  if (msg.message_thread_id !== undefined) {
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
  return store?.findThreadByReply(botId, chatId, msg.message_id)?.conversationId ?? null
}

export async function resolveTelegramCallback(params: {
  cb: TelegramRoutedCallback
  client: TelegramBotApiClient
  seam: ExternalConversationSeam | null
  host: () => ExternalConversationHost
  resolveStop: (token: string) => StopTarget | undefined
  prompts: ConnectorPromptCards<PendingTelegramPrompt>
  answering: Set<string>
  stateStore?: TelegramStateStore
}): Promise<void> {
  const { cb, client, seam, host, resolveStop, prompts, answering, stateStore } = params
  const answer = (text?: string, showAlert?: boolean) =>
    client.answerCallbackQuery({ callbackQueryId: cb.query.id, text, showAlert })
  const allowed = canActOnLocalConversation(
    cb.bot,
    'telegram',
    cb.botRef.telegramBotId,
    cb.botRef.ownerUserId,
    cb.senderId
  )
  if (cb.action === 'stop') {
    if (!allowed) {
      await answer('Only the owner or invited people can stop this.', true)
      return
    }
    const target = resolveStop(cb.token)
    if (!target || !seam) {
      await answer('No active turn to stop.')
      return
    }
    await answer('Stopping…')
    const key = { source: 'telegram' as const, externalId: target.externalId }
    await seam.cancel(host(), key, `tg-stop:${cb.query.id}`, target.turnId)
    return
  }
  if (!allowed) {
    await answer('Only the owner or invited people can answer this.', true)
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
    const extId = msg ? callbackExternalId(cb.botRef.telegramBotId, msg, stateStore) : null
    const open =
      extId && msg?.text
        ? await seam
            ?.openAsyncQuestion?.(host(), { source: 'telegram', externalId: extId })
            .catch(() => null)
        : null
    const expected = open
      ? sliceAtCodeUnitLimit(
          open.header ? `${open.header}\n\n${open.text}` : open.text,
          TELEGRAM_MAX_MESSAGE_CHARS
        )
      : null
    const status =
      expected && msg?.text?.trim() === expected.trim() ? 'Reply in this chat to answer.' : closed
    await answer(status)
    prompts.markSettled(cb.token)
    if (msg?.text && !msg.text.endsWith(status)) {
      await client
        .editMessageText({
          chatId: msg.chat.id,
          messageId: msg.message_id,
          text: promptWithStatus(msg.text, status),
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
  // Held while submitting so a double tap is not sent twice; a failed ack leaves the card open.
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
  const verb = pending.isApproval ? opt.label : `Selected: ${opt.label}`
  const text = promptWithStatus(pending.promptText, `✓ ${verb} by ${cb.senderName}`)
  const { chatId, messageId } = pending
  await client.editMessageText({ chatId, messageId, text, parseMode: 'HTML' }).catch(() => {})
}
