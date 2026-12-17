// Outbound Telegram delivery (HTML chunking, reply.md, Stop button) and prompt helper re-exports.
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
import type { TelegramStateStore } from './telegram-state-store'

export {
  buildPromptKeyboard,
  postTelegramPrompt,
  resolveTelegramCallback,
  retireTelegramPrompts,
  telegramReplyAccount,
  type PendingTelegramPrompt
} from './telegram-prompt-delivery'

export const buildStopKeyboard = (id: string): TelegramInlineKeyboardMarkup => ({
  inline_keyboard: [[{ text: 'Stop', callback_data: `s:${id.slice(0, 48)}`, style: 'danger' }]]
})

const DOCUMENT_REFUSED_RE =
  /not enough rights to send (?:documents|media)\b|CHAT_SEND_(?:DOCS|MEDIA)_FORBIDDEN/i

function isDocumentRefusedError(error: unknown): error is TelegramApiError {
  return (
    error instanceof TelegramApiError &&
    (error.httpStatus === 400 || error.httpStatus === 403) &&
    DOCUMENT_REFUSED_RE.test(error.description)
  )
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
  /** Chunks a failed earlier try already posted; they are not sent again. */
  fromChunk?: number
  onChunkSent?: () => void
}): Promise<TelegramMessage[]> {
  const dur = p.durationSec !== undefined ? ` · ${p.durationSec}s` : ''
  const footer = isPrivateTelegramChatId(p.target.chatId)
    ? ''
    : `

<i>${escapeTelegramHtml(p.botName)}${dur}</i>`
  const chunks = chunkTelegramHtml(
    `${markdownToTelegramHtml(p.markdown)}${footer}`,
    TELEGRAM_MAX_MESSAGE_CHARS
  )
  const messageThreadId = p.target.kind === 'topic' ? p.target.threadId : undefined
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
  if ((p.fromChunk ?? 0) === 0 && shouldAttachReplyDocument(p.markdown, chunks)) {
    let docMsg: TelegramMessage | null = null
    try {
      docMsg = await send((id, reply) =>
        sendReplyDocument({ ...p, target: { chatId: id } }, footer, messageThreadId, reply)
      )
    } catch (error) {
      if (!isDocumentRefusedError(error)) {
        throw error
      }
      console.warn('[telegram-bridge] reply.md refused; falling back to text:', error.description)
    }
    if (docMsg) {
      await p.stateStore.addMessageToThread(p.target.telegramBotId, p.externalId, docMsg.message_id)
      return [docMsg]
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
        replyToMessageId: i === 0 ? reply : undefined
      })
    )
    p.onChunkSent?.()
    sent.push(msg)
    await p.stateStore.addMessageToThread(p.target.telegramBotId, p.externalId, msg.message_id)
  }
  return sent
}
