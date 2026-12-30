// Inline keyboard builders, posting, and retirement for Telegram prompt cards.
import { randomBytes } from 'node:crypto'
import type { ConnectorPrompt } from '../../shared/connectors/connector-cloud-contract'
import { sliceAtCodeUnitLimit } from '../../shared/text/surrogate-safe-text-slice'
import type { BotItemChatCard } from '../bots/items/bot-item-local-cards'
import type {
  ConnectorPromptCards,
  PromptCardRetirement
} from '../external-conversations/connector-prompt-cards'
import { CODE_UNITS, cutPromptText } from '../external-conversations/cut-prompt-text'
import type { ConversationEvent } from '../external-conversations/external-conversation-events'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { isPrivateTelegramChatId, type TelegramConversationTarget } from './telegram-addressing'
import { TelegramApiError, type TelegramInlineKeyboardMarkup } from './telegram-api-types'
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

export const cutTelegramPrompt = (text: string, max = TELEGRAM_MAX_MESSAGE_CHARS): string =>
  cutPromptText(text, max, CODE_UNITS)

/** A prompt card's text plus a status line, clipped so the edit still fits one message. */
export function promptWithStatus(promptText: string, status: string): string {
  const clippedStatus = sliceAtCodeUnitLimit(status, TELEGRAM_MAX_MESSAGE_CHARS)
  const room = Math.max(0, TELEGRAM_MAX_MESSAGE_CHARS - clippedStatus.length - 2)
  const clippedPrompt = cutTelegramPrompt(promptText, room)
  return clippedPrompt
    ? `${escapeTelegramHtml(clippedPrompt)}\n\n${escapeTelegramHtml(clippedStatus)}`
    : escapeTelegramHtml(clippedStatus)
}

export async function postTelegramPrompt(
  client: TelegramBotApiClient,
  stateStore: TelegramStateStore,
  target: TelegramConversationTarget,
  externalId: string,
  prompt: ConnectorPrompt
): Promise<PendingTelegramPrompt | null> {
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
  // In a group a message that is no reply may never reach the assistant.
  const typed = isPrivateTelegramChatId(target.chatId)
    ? 'Type your answer here.'
    : 'Reply to this message to answer.'
  const how =
    prompt.kind === 'unsupported' && prompt.byReply ? typed : 'Answer in Orca to continue.'
  const msg = await client.sendMessage({
    chatId: target.chatId,
    text: orcaOnly ? promptWithStatus(text, how) : cutTelegramPrompt(text),
    parseMode: orcaOnly ? 'HTML' : undefined,
    messageThreadId: target.threadId,
    replyMarkup: masked || orcaOnly ? undefined : buildPromptKeyboard(token, options, isApproval)
  })
  if (masked) {
    return null
  }
  await stateStore.addMessageToThread(target.telegramBotId, externalId, msg.message_id)
  return {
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

/** The choice and where it was made, apart as on a Lark card, so neither reads as part of the other. */
const answerLine = (where: string, label?: string): string =>
  label ? `✓ ${label} · ${where}` : `✓ ${where}`

/** Message ids are only unique within their chat. */
export const telegramItemCardRef = (chatId: number, messageId: number): string =>
  `${chatId}/${messageId}`

/** The group's new id, which Telegram names when it refuses the old one. */
const movedTo = (error: unknown): number | undefined =>
  error instanceof TelegramApiError ? error.migrateToChatId : undefined

/** Posts an item's question card, or rewrites the one at `ref`; its chat and message id. */
export async function putTelegramItemCard(
  client: TelegramBotApiClient,
  stateStore: TelegramStateStore,
  target: TelegramConversationTarget,
  externalId: string,
  { key, title, body, options, closed }: BotItemChatCard,
  ref?: string
): Promise<string> {
  const asked = `${title}\n\n${body}`
  const status = {
    answeredHere: answerLine('Answered here', closed?.label),
    answeredInOrca: answerLine('Answered in Orca', closed?.label),
    answered: answerLine('Answered'),
    noLongerWaiting: 'No longer waiting for an answer.',
    answerInOrca: 'Answer in Orca to continue.',
    answerHereOrInOrca: 'Answer here or in Orca.',
    open: null
  }[closed?.how ?? (options.length > 0 ? 'open' : 'answerHereOrInOrca')]
  const message = {
    text: status ? promptWithStatus(asked, status) : escapeTelegramHtml(cutTelegramPrompt(asked)),
    parseMode: 'HTML' as const,
    replyMarkup: status
      ? undefined
      : buildPromptKeyboard(
          key,
          options.map(({ label }) => ({ id: '', label })),
          false
        )
  }
  const chatNow = stateStore.chatIdNow(target.telegramBotId, target.chatId)
  if (ref) {
    // A moved group numbers its messages anew, so a card is only ever edited in the chat it is in.
    const [chatId = target.chatId, messageId = 0] = ref.split('/').map(Number)
    const isLeft = chatNow !== target.chatId && chatId !== chatNow
    try {
      if (!isLeft) {
        await client.editMessageText({ ...message, chatId, messageId })
        return ref
      }
    } catch (error) {
      const why = error instanceof TelegramApiError ? error.description : ''
      if (/not modified/i.test(why)) {
        return ref
      }
      if (
        movedTo(error) === undefined &&
        !/message to edit not found|message can't be edited/i.test(why)
      ) {
        throw error
      }
    }
    // Refused for good: an open question is posted anew.
    if (closed) {
      return ref
    }
  }
  const post = async (chatId: number): Promise<string> => {
    const isFirstChat = chatId === target.chatId
    const { message_id: messageId } = await client.sendMessage({
      ...message,
      chatId,
      messageThreadId: target.threadId,
      replyToMessageId: target.kind === 'chain' && isFirstChat ? target.rootMessageId : undefined
    })
    if (isFirstChat) {
      // Sent is sent: losing this only costs a group reply to the card its way to the assistant.
      await stateStore
        .addMessageToThread(target.telegramBotId, externalId, messageId)
        .catch((error: unknown) =>
          console.warn('[telegram] item card not kept in its thread', error)
        )
    }
    return telegramItemCardRef(chatId, messageId)
  }
  return post(chatNow).catch((error: unknown) => {
    const chatId = movedTo(error)
    if (chatId === undefined) {
      throw error
    }
    return post(chatId)
  })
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
          ? answerLine('Answered here')
          : answerLine('Answered in Orca', why.answeredWith)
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
    post: (p) =>
      postTelegramPrompt(client, deps.stateStore, target, event.conversation.externalId, p),
    retire: (cards, why) => retireTelegramPrompts(client, cards, why),
    onShown: (promptId) => deps.seam()?.promptShown?.(event.conversation, promptId)
  })
