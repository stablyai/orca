// Outbound Telegram delivery (HTML chunking, reply.md, inline buttons) and prompt & callback helpers.
import { randomBytes } from 'node:crypto'
import { sliceAtCodeUnitLimit } from '../../shared/text/surrogate-safe-text-slice'
import type { ConnectorPrompt } from '../../shared/connectors/connector-cloud-contract'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { canActOnLocalConversation } from '../external-conversations/local-connector-admission'
import {
  isPrivateTelegramChatId,
  type TelegramConversationTarget,
  type TelegramRoutedCallback
} from './telegram-addressing'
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

export type PendingTelegramPrompt = {
  externalId: string
  promptId: string
  isApproval: boolean
  chatId: number
  messageId: number
  promptText: string
  options: { id: string; label: string }[]
}

export const telegramReplyAccount = (id: string): string => `telegram:${id}`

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

export async function postTelegramPrompt(
  client: TelegramBotApiClient,
  target: TelegramConversationTarget,
  externalId: string,
  prompt: ConnectorPrompt
): Promise<{ token: string; entry: PendingTelegramPrompt } | null> {
  if (prompt.kind === 'unsupported' || prompt.options.length === 0) {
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
      : prompt.header
        ? `${prompt.header}\n\n${prompt.question}`
        : prompt.question
  const options = prompt.options.map((o) => ({ id: o.id, label: o.label }))
  const msg = await client
    .sendMessage({
      chatId: target.chatId,
      text: sliceAtCodeUnitLimit(text, TELEGRAM_MAX_MESSAGE_CHARS),
      messageThreadId: target.kind === 'topic' ? target.threadId : undefined,
      replyMarkup: masked ? undefined : buildPromptKeyboard(token, options, isApproval)
    })
    .catch(() => null)
  if (!msg || masked) {
    return null
  }
  return {
    token,
    entry: {
      externalId,
      promptId: prompt.promptId,
      isApproval,
      chatId: target.chatId,
      messageId: msg.message_id,
      promptText: text,
      options
    }
  }
}

export async function resolveTelegramCallback(params: {
  cb: TelegramRoutedCallback
  client: TelegramBotApiClient
  seam: ExternalConversationSeam | null
  host: () => ExternalConversationHost
  stopIndex: Map<string, string>
  prompts: Map<string, PendingTelegramPrompt>
}): Promise<void> {
  const { cb, client, seam, host, stopIndex, prompts } = params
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
    await answer('Stopping…')
    const externalId = stopIndex.get(cb.token)
    if (externalId && seam) {
      await seam.cancel(host(), { source: 'telegram', externalId }, `tg-stop:${cb.query.id}`)
    }
    return
  }
  if (!allowed) {
    await answer('Only the owner or invited people can answer this.', true)
    return
  }
  const pending = prompts.get(cb.token)
  if (!pending) {
    await answer('This prompt has already been answered.')
    return
  }
  const opt = pending.options[cb.optionIndex ?? -1]
  if (!opt) {
    await answer('Invalid option.')
    return
  }
  // Removed only while submitting (blocks a double tap); a failed ack or refusal puts it back.
  prompts.delete(cb.token)
  const key = { source: 'telegram' as const, externalId: pending.externalId }
  const result = await answer()
    .then(() => seam?.answer(host(), key, pending.promptId, opt.id))
    .catch(() => undefined)
  if (result?.outcome !== 'accepted') {
    prompts.set(cb.token, pending)
    return
  }
  const verb = pending.isApproval ? opt.label : `Selected: ${opt.label}`
  const text = `${escapeTelegramHtml(pending.promptText)}\n\n✓ ${escapeTelegramHtml(verb)} by ${escapeTelegramHtml(cb.senderName)}`
  await client
    .editMessageText({
      chatId: pending.chatId,
      messageId: pending.messageId,
      text,
      parseMode: 'HTML'
    })
    .catch(() => undefined)
}

/** A prompt answered in Orca: its Telegram message loses its buttons and says so. */
export async function retireTelegramPrompt(
  client: TelegramBotApiClient,
  prompts: Map<string, PendingTelegramPrompt>,
  answered: { externalId: string; promptId: string; answeredWith?: string }
): Promise<void> {
  for (const [token, entry] of prompts) {
    if (entry.externalId !== answered.externalId || entry.promptId !== answered.promptId) {
      continue
    }
    prompts.delete(token)
    const how = answered.answeredWith
      ? `${entry.isApproval ? '' : 'Selected: '}${answered.answeredWith} in Orca`
      : 'Answered in Orca'
    await client
      .editMessageText({
        chatId: entry.chatId,
        messageId: entry.messageId,
        text: `${escapeTelegramHtml(entry.promptText)}

✓ ${escapeTelegramHtml(how)}`,
        parseMode: 'HTML'
      })
      .catch(() => undefined)
  }
}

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
