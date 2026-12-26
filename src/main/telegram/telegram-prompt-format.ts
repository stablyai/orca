// Inline keyboard builders, posting, and retirement for Telegram prompt cards.
import { randomBytes } from 'node:crypto'
import type { ConnectorPrompt } from '../../shared/connectors/connector-cloud-contract'
import { sliceAtCodeUnitLimit } from '../../shared/text/surrogate-safe-text-slice'
import type {
  ConnectorPromptCards,
  PostedCard,
  PromptCardRetirement
} from '../external-conversations/connector-prompt-cards'
import type { ConversationEvent } from '../external-conversations/external-conversation-events'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { answerCardReply } from '../external-conversations/answer-card-reply'
import type { TelegramBridgeDeps } from './telegram-bridge-types'
import { canActOnLocalConversation } from '../local-connectors/sender-role'
import {
  isPrivateTelegramChatId,
  type TelegramConversationTarget,
  type TelegramRoutedCallback,
  type TelegramRoutedMessage
} from './telegram-addressing'
import type { TelegramInlineKeyboardMarkup } from './telegram-api-types'
import type { TelegramBotApiClient } from './telegram-bot-api'
import { escapeTelegramHtml, TELEGRAM_MAX_MESSAGE_CHARS } from './telegram-format'
import type { TelegramStateStore } from './telegram-state-store'

export type PendingTelegramPrompt = {
  token: string
  externalId: string
  promptId: string
  isApproval: boolean
  chatId: number
  messageId: number
  promptText: string
  options: { id: string; label: string }[]
}

export const buildStopKeyboard = (id: string): TelegramInlineKeyboardMarkup => ({
  inline_keyboard: [[{ text: 'Stop', callback_data: `s:${id.slice(0, 48)}`, style: 'danger' }]]
})

export function buildPromptKeyboard(
  token: string,
  options: readonly { id: string; label: string }[],
  isApproval: boolean
): TelegramInlineKeyboardMarkup {
  const rows: TelegramInlineKeyboardMarkup['inline_keyboard'] = []
  for (let i = 0; i < options.length; i += 2) {
    rows.push(
      options.slice(i, i + 2).map((opt, off) => {
        const key = `${opt.id} ${opt.label}`
        const style = !isApproval
          ? undefined
          : /deny|reject|decline|cancel/i.test(key)
            ? 'danger'
            : /approve|allow|yes|accept/i.test(key)
              ? 'success'
              : undefined
        return {
          text: sliceAtCodeUnitLimit(opt.label, 64),
          callback_data: `p:${token}:${i + off}`.slice(0, 64),
          ...(style ? { style } : {})
        }
      })
    )
  }
  return { inline_keyboard: rows }
}

/** A prompt card's text plus a status line, clipped so the edit still fits one message. */
export function promptWithStatus(promptText: string, status: string): string {
  const clippedStatus = sliceAtCodeUnitLimit(status, TELEGRAM_MAX_MESSAGE_CHARS)
  const room = Math.max(0, TELEGRAM_MAX_MESSAGE_CHARS - clippedStatus.length - 2)
  const clippedPrompt = room > 0 ? sliceAtCodeUnitLimit(promptText, room) : ''
  return clippedPrompt
    ? `${escapeTelegramHtml(clippedPrompt)}\n\n${escapeTelegramHtml(clippedStatus)}`
    : escapeTelegramHtml(clippedStatus)
}

export async function postTelegramPrompt(
  client: TelegramBotApiClient,
  stateStore: TelegramStateStore,
  target: TelegramConversationTarget,
  externalId: string,
  prompt: ConnectorPrompt,
  acceptsReply = false
): Promise<PostedCard<PendingTelegramPrompt> | null> {
  if (prompt.kind !== 'unsupported' && prompt.options.length === 0) {
    return null
  }
  const token = randomBytes(4).toString('hex')
  const isApproval = prompt.kind === 'approval'
  // Outside a private chat an Orca-raised prompt shows neither its text nor its option labels.
  const masked = prompt.raisedBy === 'orca' && !isPrivateTelegramChatId(target.chatId)
  const text = masked
    ? 'Needs attention in Orca.'
    : isApproval
      ? prompt.summary
        ? `${prompt.tool}\n\n${prompt.summary}`
        : `Approve ${prompt.tool}?`
      : prompt.kind === 'unsupported'
        ? (prompt.text ?? 'Needs attention in Orca.')
        : prompt.header
          ? `${prompt.header}\n\n${prompt.question}`
          : prompt.question
  const options = prompt.kind === 'unsupported' ? [] : prompt.options
  const orcaOnly = !masked && options.length === 0
  const content = {
    text: orcaOnly
      ? promptWithStatus(text, 'Answer in Orca to continue.')
      : sliceAtCodeUnitLimit(text, TELEGRAM_MAX_MESSAGE_CHARS),
    parseMode: orcaOnly ? ('HTML' as const) : undefined,
    replyMarkup: masked || orcaOnly ? undefined : buildPromptKeyboard(token, options, isApproval)
  }
  const { chatId, telegramBotId } = target
  // Never invite replies until the message ID survives a restart.
  const msg = await client.sendMessage({
    chatId,
    messageThreadId: target.kind === 'topic' ? target.threadId : undefined,
    ...(acceptsReply ? { text: 'Needs attention in Orca.' } : content)
  })
  if (masked) {
    return null
  }
  if (acceptsReply) {
    await stateStore.rememberQuestionCard(telegramBotId, chatId, msg.message_id)
  }
  await stateStore.addMessageToThread(telegramBotId, externalId, msg.message_id)
  return {
    activate: acceptsReply
      ? () => client.editMessageText({ chatId, messageId: msg.message_id, ...content })
      : undefined,
    token,
    externalId,
    promptId: prompt.promptId,
    isApproval,
    chatId: target.chatId,
    messageId: msg.message_id,
    promptText: text,
    options
  }
}

/** Prompts answered in Orca, superseded, or whose turn ended lose their buttons and say so. */
export async function retireTelegramPrompts(
  client: TelegramBotApiClient,
  prompts: readonly PendingTelegramPrompt[],
  why: PromptCardRetirement
): Promise<void> {
  for (const entry of prompts) {
    const how =
      why.kind === 'closed'
        ? 'This prompt is no longer pending.'
        : why.kind === 'answered_here'
          ? '✓ Answered here'
          : `✓ ${
              why.answeredWith
                ? `${entry.isApproval ? '' : 'Selected: '}${why.answeredWith} in Orca`
                : 'Answered in Orca'
            }`
    await client
      .editMessageText({
        chatId: entry.chatId,
        messageId: entry.messageId,
        text: promptWithStatus(entry.promptText, how),
        parseMode: 'HTML'
      })
      .catch(() => undefined)
  }
}

export const handleTelegramPromptSeamEvent = (
  prompts: ConnectorPromptCards<PendingTelegramPrompt>,
  client: TelegramBotApiClient,
  deps: { stateStore: TelegramStateStore; seam: () => ExternalConversationSeam | null },
  target: TelegramConversationTarget,
  event: ConversationEvent
): Promise<boolean> =>
  prompts.handle(event, {
    post: (p, acceptsReply) =>
      postTelegramPrompt(
        client,
        deps.stateStore,
        target,
        event.conversation.externalId,
        p,
        acceptsReply
      ),
    retire: (cards, why) => retireTelegramPrompts(client, cards, why),
    onShown: (promptId) => deps.seam()?.promptShown?.(event.conversation, promptId)
  })

export function canAnswerTelegramNow(
  deps: TelegramBridgeDeps,
  { botRef, senderId }: TelegramRoutedMessage | TelegramRoutedCallback
): boolean {
  const { telegramBotId, installationId, botId } = botRef
  const bot = deps.getBotForTelegramId(telegramBotId)
  if (!bot || bot.id !== botId || deps.getInstallationId?.(telegramBotId) !== installationId) {
    return false
  }
  const owner = deps.getOwnerUserId ? deps.getOwnerUserId(telegramBotId) : botRef.ownerUserId
  return canActOnLocalConversation(bot, 'telegram', telegramBotId, owner, senderId)
}

export async function answerTelegramReply(
  routed: TelegramRoutedMessage,
  client: TelegramBotApiClient,
  seam: ExternalConversationSeam,
  deps: TelegramBridgeDeps,
  prompts: ConnectorPromptCards<PendingTelegramPrompt>,
  isStale: () => boolean
): Promise<boolean> {
  const { botRef, message, externalId, text } = routed
  const parent = message.reply_to_message
  if (!parent) {
    return false
  }
  const card = prompts.findReply(
    (c) =>
      c.externalId === externalId &&
      c.chatId === message.chat.id &&
      c.messageId === parent.message_id
  )
  if (
    !card &&
    !deps.stateStore.wasQuestionCard(botRef.telegramBotId, message.chat.id, parent.message_id)
  ) {
    return false
  }
  return answerCardReply({
    source: 'telegram',
    seam,
    host: deps.host,
    cards: prompts,
    isStale,
    card,
    text: message.text ? text : '',
    canAnswer: () => canAnswerTelegramNow(deps, routed),
    retire: (cards, why) => retireTelegramPrompts(client, cards, why),
    notify: (notice) =>
      client.sendMessage({
        chatId: message.chat.id,
        text: notice,
        replyToMessageId: message.message_id,
        messageThreadId: message.message_thread_id
      })
  })
}
