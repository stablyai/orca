// Outbound Telegram answer delivery: Rich Messages -> reply.md -> balanced HTML chunks.
import { formatNativeChatDuration } from '#shared/native-chat/transcript/turns/native-chat-duration'
import { isPrivateTelegramChatId, type TelegramConversationTarget } from './telegram-addressing'
import {
  TelegramApiError,
  type TelegramInlineKeyboardMarkup,
  type TelegramMessage
} from './telegram-api-types'
import type { TelegramBotApiClient } from './telegram-bot-api'
import {
  chunkTelegramHtml,
  escapeTelegramHtml,
  markdownToTelegramHtml,
  shouldAttachReplyDocument,
  stripTelegramHtml,
  TELEGRAM_MAX_MESSAGE_CHARS
} from './telegram-format'
import { sendReplyDocument } from './telegram-media'
import {
  buildTelegramRichMessage,
  shouldFallbackFromRichMessageError
} from './telegram-rich-format'
import type { TelegramStateStore } from './telegram-state-store'

const MEDIA_REFUSED_RE =
  /not enough rights to send (?:photos|documents|media)\b|CHAT_SEND_(?:PHOTOS|DOCS|MEDIA)_FORBIDDEN/i

export function isTelegramFileRefusedError(error: unknown): error is TelegramApiError {
  return (
    error instanceof TelegramApiError &&
    (error.httpStatus === 400 || error.httpStatus === 403) &&
    MEDIA_REFUSED_RE.test(error.description)
  )
}

export function formatTelegramAnswer(p: {
  target: TelegramConversationTarget
  markdown: string
  botName: string
  durationSec?: number
}): { html: string; footer: string } {
  const dur = p.durationSec !== undefined ? ` · ${formatNativeChatDuration(p.durationSec)}` : ''
  const footer = isPrivateTelegramChatId(p.target.chatId)
    ? ''
    : `\n\n<i>${escapeTelegramHtml(p.botName)}${dur}</i>`
  const formatted = markdownToTelegramHtml(p.markdown)
  // Why: Markdown can format to nothing (a bare `>`), and a reply never sent must not count as sent.
  const body = stripTelegramHtml(formatted).trim() ? formatted : escapeTelegramHtml(p.markdown)
  return { html: `${body}${footer}`, footer }
}

export async function deliverTelegramAnswer(p: {
  client: TelegramBotApiClient
  stateStore: TelegramStateStore
  externalId: string
  target: TelegramConversationTarget
  markdown: string
  botName: string
  replyToMessageId?: number
  durationSec?: number
  /** Goes under the last chunk. */
  replyMarkup?: TelegramInlineKeyboardMarkup
  /** Chunks a failed earlier try already posted; they are not sent again. */
  fromChunk?: number
  onChunkSent?: () => void | Promise<void>
  /** Called after Telegram accepts a send, before thread tracking indexes its message id. */
  onMessageAccepted?: (
    messageId: number,
    wholeReply: boolean,
    trackThread?: boolean
  ) => void | Promise<void>
}): Promise<TelegramMessage[]> {
  const dur = p.durationSec !== undefined ? ` · ${formatNativeChatDuration(p.durationSec)}` : ''
  const isPrivate = isPrivateTelegramChatId(p.target.chatId)
  const richFooter = isPrivate ? undefined : `${p.botName}${dur}`
  const { html: answer, footer } = formatTelegramAnswer(p)
  const chunks = chunkTelegramHtml(answer, TELEGRAM_MAX_MESSAGE_CHARS)
  const messageThreadId = p.target.threadId
  let chatId = p.target.chatId
  let replyId =
    p.replyToMessageId ?? (p.target.kind === 'chain' ? p.target.rootMessageId : undefined)
  // A group that became a supergroup answers 400 with its new id; the old chat's message ids
  // mean nothing there, so the answer goes to the new chat without a reply target.
  const send = async (post: (chatId: number, replyId?: number) => Promise<TelegramMessage>) => {
    try {
      return await post(chatId, replyId)
    } catch (error) {
      const moved = error instanceof TelegramApiError ? error.migrateToChatId : undefined
      if (moved === undefined || moved === chatId) {
        throw error
      }
      chatId = moved
      replyId = undefined
      return await post(chatId, undefined)
    }
  }
  // The new chat numbers its messages itself: such a number in the old conversation names another one.
  const noteInThread = async ({ message_id: id }: TelegramMessage): Promise<void> => {
    if (chatId === p.target.chatId) {
      await p.stateStore.addMessageToThread(p.target.telegramBotId, p.externalId, id)
    }
  }
  const trySingle = async (
    post: (id: number, reply?: number) => Promise<TelegramMessage>,
    canFallback: (error: unknown) => error is TelegramApiError,
    label: string
  ): Promise<TelegramMessage[] | null> => {
    let msg: TelegramMessage
    try {
      msg = await send(post)
    } catch (error) {
      if (!canFallback(error)) {
        throw error
      }
      console.warn(`[telegram-bridge] ${label}; falling back:`, error.description)
      return null
    }
    await p.onMessageAccepted?.(msg.message_id, true, chatId === p.target.chatId)
    // Mark every covered chunk first so a state-read failure during thread tracking never reposts.
    for (let i = 0; i < chunks.length; i += 1) {
      await p.onChunkSent?.()
    }
    await noteInThread(msg)
    return [msg]
  }
  if ((p.fromChunk ?? 0) === 0) {
    const richMessage = buildTelegramRichMessage(p.markdown, {
      footerText: richFooter,
      htmlChunks: chunks
    })
    if (richMessage) {
      const richSent = await trySingle(
        (id, reply) =>
          p.client.sendRichMessage({
            chatId: id,
            richMessage,
            messageThreadId,
            replyToMessageId: reply,
            replyMarkup: p.replyMarkup
          }),
        shouldFallbackFromRichMessageError,
        'sendRichMessage rejected'
      )
      if (richSent) {
        return richSent
      }
    }
    if (!p.replyMarkup && shouldAttachReplyDocument(p.markdown, chunks)) {
      const docSent = await trySingle(
        (id, reply) =>
          sendReplyDocument({ ...p, target: { chatId: id } }, footer, messageThreadId, reply),
        isTelegramFileRefusedError,
        'reply.md refused'
      )
      if (docSent) {
        return docSent
      }
    }
  }
  const sent: TelegramMessage[] = []
  for (let i = p.fromChunk ?? 0; i < chunks.length; i += 1) {
    const html = chunks[i]!
    const msg = await send((id, reply) =>
      p.client.sendMessageWithHtmlFallback({
        chatId: id,
        html,
        plainFallback: stripTelegramHtml(html),
        disableWebPagePreview: true,
        messageThreadId,
        replyToMessageId: i === 0 ? reply : undefined,
        replyMarkup: i === chunks.length - 1 ? p.replyMarkup : undefined
      })
    )
    await p.onMessageAccepted?.(msg.message_id, false, chatId === p.target.chatId)
    await p.onChunkSent?.()
    sent.push(msg)
    await noteInThread(msg)
  }
  return sent
}
