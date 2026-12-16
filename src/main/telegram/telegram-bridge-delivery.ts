// Outbound Telegram delivery (HTML chunking, reply.md, inline buttons) and prompt & callback helpers.
import { randomBytes } from 'node:crypto'
import { sliceAtCodeUnitLimit } from '../../shared/text/surrogate-safe-text-slice'
import type { ConnectorPrompt } from '../../shared/connectors/connector-cloud-contract'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import type {
  ConnectorPromptCards,
  PromptCardRetirement
} from '../external-conversations/connector-prompt-cards'
import { canActOnLocalConversation } from '../local-connectors/admission'
import type { StopTarget } from '../local-connectors/turn-ui'
import {
  isPrivateTelegramChatId,
  type TelegramConversationTarget,
  type TelegramRoutedCallback
} from './telegram-addressing'
import type { TelegramInlineKeyboardMarkup } from './telegram-api-types'
import type { TelegramBotApiClient } from './telegram-bot-api'
import { escapeTelegramHtml, TELEGRAM_MAX_MESSAGE_CHARS } from './telegram-format'
import type { TelegramStateStore } from './telegram-state-store'

export { deliverTelegramAnswer, isTelegramFileRefusedError } from './telegram-answer-delivery'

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

export { telegramReplyAccount } from './telegram-addressing'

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
  stateStore: TelegramStateStore,
  target: TelegramConversationTarget,
  externalId: string,
  prompt: ConnectorPrompt
): Promise<PendingTelegramPrompt | null> {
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
  const msg = await client.sendMessage({
    chatId: target.chatId,
    text: sliceAtCodeUnitLimit(text, TELEGRAM_MAX_MESSAGE_CHARS),
    messageThreadId: target.kind === 'topic' ? target.threadId : undefined,
    replyMarkup: masked ? undefined : buildPromptKeyboard(token, options, isApproval)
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

export async function resolveTelegramCallback(params: {
  cb: TelegramRoutedCallback
  client: TelegramBotApiClient
  seam: ExternalConversationSeam | null
  host: () => ExternalConversationHost
  resolveStop: (token: string) => StopTarget | undefined
  prompts: ConnectorPromptCards<PendingTelegramPrompt>
  answering: Set<string>
}): Promise<void> {
  const { cb, client, seam, host, resolveStop, prompts, answering } = params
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
    await answer('This prompt has already been answered.')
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
  const result = await answer()
    .then(() => seam?.answer(host(), key, pending.promptId, opt.id))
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

/** A prompt card's text plus a status line, clipped so the edit still fits one message. */
function promptWithStatus(promptText: string, status: string): string {
  const room = Math.max(0, TELEGRAM_MAX_MESSAGE_CHARS - status.length - 2)
  return `${escapeTelegramHtml(sliceAtCodeUnitLimit(promptText, room))}\n\n${escapeTelegramHtml(status)}`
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
