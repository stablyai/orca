// Outbound Telegram delivery (HTML chunking, reply.md, inline buttons), prompt & callback helpers, and outbox drain.
import { randomBytes } from 'node:crypto'
import type { Bot } from '../../shared/bot-types'
import type { ConnectorPrompt } from '../../shared/connectors/connector-cloud-contract'
import { outcomeSentence } from '../connector-cloud/connector-reply-outcome-sentence'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import {
  parseTelegramConversationExternalId,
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
import type { TurnSlot } from './telegram-bridge-slots'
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
          text: opt.label.slice(0, 64),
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
  // Outside a DM an Orca-raised prompt shows neither its text nor its option labels.
  const masked = prompt.raisedBy === 'orca' && target.kind !== 'dm'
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
      text: text.slice(0, TELEGRAM_MAX_MESSAGE_CHARS),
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
  if (cb.action === 'stop') {
    if (cb.role === 'unauthorized') {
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
  const pending = prompts.get(cb.token)
  if (!pending) {
    await answer('This prompt has already been answered.')
    return
  }
  if (!(pending.isApproval ? cb.role === 'owner' : cb.role !== 'unauthorized')) {
    await answer(
      pending.isApproval
        ? 'Only the owner can approve this.'
        : 'Only the owner or invited people can answer this.',
      true
    )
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

export async function deliverTelegramAnswer(p: {
  client: TelegramBotApiClient
  stateStore: TelegramStateStore
  externalId: string
  target: TelegramConversationTarget
  markdown: string
  botName: string
  replyToMessageId?: number
  durationSec?: number
  onFirstMessage?: () => void
}): Promise<TelegramMessage[]> {
  const dur = p.durationSec !== undefined ? ` · ${p.durationSec}s` : ''
  const footer = p.target.kind === 'dm' ? '' : `\n\n<i>${escapeTelegramHtml(p.botName)}${dur}</i>`
  const chunks = chunkTelegramHtml(
    `${markdownToTelegramHtml(p.markdown)}${footer}`,
    TELEGRAM_MAX_MESSAGE_CHARS
  )
  const messageThreadId = p.target.kind === 'topic' ? p.target.threadId : undefined
  const replyId =
    p.replyToMessageId ?? (p.target.kind === 'chain' ? p.target.rootMessageId : undefined)
  if (shouldAttachReplyDocument(p.markdown, chunks)) {
    const docMsg = await sendReplyDocument(p, footer, messageThreadId, replyId)
    p.onFirstMessage?.()
    await p.stateStore.addMessageToThread(p.target.telegramBotId, p.externalId, docMsg.message_id)
    return [docMsg]
  }
  const sent: TelegramMessage[] = []
  for (let i = 0; i < chunks.length; i += 1) {
    const html = chunks[i]!
    const msg = await p.client.sendMessageWithHtmlFallback({
      chatId: p.target.chatId,
      html,
      plainFallback: stripTelegramHtml(html),
      disableWebPagePreview: true,
      messageThreadId,
      replyToMessageId: i === 0 ? replyId : undefined
    })
    if (i === 0) {
      p.onFirstMessage?.()
    }
    sent.push(msg)
    await p.stateStore.addMessageToThread(p.target.telegramBotId, p.externalId, msg.message_id)
  }
  return sent
}

function isPermanentSendFailure(err: unknown): boolean {
  return (
    err instanceof TelegramApiError &&
    err.kind !== 'entity_parse' &&
    err.kind !== 'rate_limit' &&
    err.kind !== 'network' &&
    (err.httpStatus === 400 || err.httpStatus === 403 || err.httpStatus === 404)
  )
}

export async function drainTelegramOutboxForBot(p: {
  journal: ConnectorReplyJournal
  telegramBotId: string
  client: TelegramBotApiClient
  stateStore: TelegramStateStore
  getBot: () => Bot | null
  finishSlot: (id: string, count: number) => Promise<TurnSlot | undefined>
  onRetryAfter?: (delayMs: number) => void
  now: () => number
}): Promise<void> {
  const rows = await p.journal
    .readOwed(telegramReplyAccount(p.telegramBotId), null, 50)
    .catch(() => {
      p.onRetryAfter?.(15_000)
      return []
    })
  const groups = new Map<string, typeof rows>()
  for (const row of rows) {
    if (row.fill && parseTelegramConversationExternalId(row.conversation.externalId)) {
      const key = `${row.conversation.externalId}\0${row.fill.answerDeliveryId}`
      groups.set(key, [...(groups.get(key) ?? []), row])
    }
  }
  for (const group of groups.values()) {
    const first = group[0]!
    const target = parseTelegramConversationExternalId(first.conversation.externalId)!
    const ack = () =>
      p.journal
        .sent(group.map((r) => ({ account: r.account, deliveryId: r.deliveryId })))
        .catch(() => undefined)
    const slot = await p.finishSlot(first.conversation.externalId, group.length)
    const botName = p.getBot()?.name ?? 'Orca'
    const fill = first.fill!
    const durationSec =
      fill.tookMs !== undefined
        ? Math.max(1, Math.round(fill.tookMs / 1000))
        : slot
          ? Math.max(1, Math.round((p.now() - slot.startedAt) / 1000))
          : undefined
    try {
      await deliverTelegramAnswer({
        client: p.client,
        stateStore: p.stateStore,
        externalId: first.conversation.externalId,
        target,
        markdown: fill.prose?.trim() || outcomeSentence(fill.outcome, botName),
        botName,
        replyToMessageId: slot?.replyToMessageId,
        durationSec
      })
      await ack()
    } catch (error) {
      if (isPermanentSendFailure(error)) {
        await ack()
      } else if (error instanceof TelegramApiError && error.kind === 'rate_limit') {
        p.onRetryAfter?.(Math.max(1000, (error.retryAfterSec ?? 1) * 1000))
        break
      } else {
        p.onRetryAfter?.(15_000)
      }
      console.warn('[telegram-bridge] reply delivery failed', error)
    }
  }
}
