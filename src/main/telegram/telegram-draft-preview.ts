// Draft preview formatting, surrogate-safe 4,096-char tail bounding, and live-text/activity helpers.
import { quietBotAnswer } from '../../shared/bot-quiet-result'
import type { AgentJournalRenderItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import { rootAssistantProse } from '../../shared/agent-session/requests/structured-agent-session-latest-request'
import { sliceAtCodeUnitLimit } from '../../shared/text/surrogate-safe-text-slice'
import type { ActivityEvent } from '../external-conversations/external-conversation-turn-activity'
import { TelegramApiError, type TelegramSendMessageDraftParams } from './telegram-api-types'
import {
  chunkTelegramHtml,
  escapeTelegramHtml,
  markdownToTelegramHtml,
  stripTelegramHtml,
  TELEGRAM_MAX_MESSAGE_CHARS
} from './telegram-format'

const DRAFT_TAIL_PREFIX = '…\n'

/** Validates draft_id and builds the Bot API JSON payload for sendMessageDraft. */
export function buildSendMessageDraftPayload(
  params: TelegramSendMessageDraftParams
): Record<string, unknown> {
  if (!Number.isSafeInteger(params.draftId) || params.draftId === 0) {
    throw new TelegramApiError({
      method: 'sendMessageDraft',
      httpStatus: 400,
      description: 'draft_id must be a non-zero integer.'
    })
  }
  const raw: Record<string, unknown> = {
    chat_id: params.chatId,
    draft_id: params.draftId,
    text: params.text,
    parse_mode: params.parseMode,
    entities: params.entities ? [...params.entities] : undefined,
    message_thread_id: params.messageThreadId,
    can_stop: params.canStop,
    keep_on_stop: params.keepOnStop
  }
  return Object.fromEntries(Object.entries(raw).filter(([, value]) => value !== undefined))
}

/** Returns the trailing `limit` UTF-16 code units without splitting a surrogate pair. */
export function sliceTailAtCodeUnitLimit(text: string, limit: number): string {
  if (limit <= 0) {
    return ''
  }
  if (text.length <= limit) {
    return text
  }
  let start = text.length - limit
  const firstCode = text.charCodeAt(start)
  if (firstCode >= 0xdc00 && firstCode <= 0xdfff) {
    start += 1
  }
  return text.slice(start)
}

function advancePastLowSurrogate(text: string, index: number): number {
  if (index < text.length) {
    const code = text.charCodeAt(index)
    if (code >= 0xdc00 && code <= 0xdfff) {
      return index + 1
    }
  }
  return index
}

function fitTrailingTelegramHtml(rawTail: string, bodyLimit: number): string {
  const direct = markdownToTelegramHtml(rawTail)
  if (direct.length <= bodyLimit) {
    return direct
  }
  let lo = 1
  let hi = rawTail.length
  let best = ''
  while (lo < hi) {
    const rawMid = Math.floor((lo + hi) / 2)
    const safeMid = advancePastLowSurrogate(rawTail, rawMid)
    const candidate = markdownToTelegramHtml(rawTail.slice(safeMid))
    if (candidate.length <= bodyLimit) {
      if (candidate.length > 0) {
        best = candidate
      }
      hi = rawMid
    } else {
      lo = rawMid + 1
    }
  }
  if (best) {
    return best
  }
  const plainTail = sliceTailAtCodeUnitLimit(stripTelegramHtml(direct), bodyLimit)
  const escaped = escapeTelegramHtml(plainTail)
  const chunk = chunkTelegramHtml(escaped, bodyLimit).at(-1) ?? ''
  return chunk.length <= bodyLimit ? chunk : ''
}

/** Formats streaming Markdown into balanced Telegram HTML + plain fallback bounded to maxChars. */
export function formatTelegramDraftPreview(
  markdown: string,
  maxChars = TELEGRAM_MAX_MESSAGE_CHARS
): { html: string; plain: string } {
  const trimmed = markdown.trim()
  if (!trimmed || maxChars <= 0) {
    return { html: '', plain: '' }
  }
  if (trimmed.length <= maxChars) {
    const fullHtml = markdownToTelegramHtml(trimmed)
    if (fullHtml.length <= maxChars) {
      return {
        html: fullHtml,
        plain: sliceAtCodeUnitLimit(stripTelegramHtml(fullHtml), maxChars)
      }
    }
  }
  if (maxChars <= DRAFT_TAIL_PREFIX.length) {
    const plain = sliceTailAtCodeUnitLimit(trimmed, maxChars)
    const escaped = escapeTelegramHtml(plain)
    return { html: escaped.length <= maxChars ? escaped : '', plain }
  }
  const bodyLimit = maxChars - DRAFT_TAIL_PREFIX.length
  const rawTail = sliceTailAtCodeUnitLimit(trimmed, bodyLimit)
  const tailHtml = fitTrailingTelegramHtml(rawTail, bodyLimit)
  const html = tailHtml ? `${DRAFT_TAIL_PREFIX}${tailHtml}` : ''
  const plainBody = sliceTailAtCodeUnitLimit(
    tailHtml ? stripTelegramHtml(tailHtml) : rawTail,
    bodyLimit
  )
  const plain = plainBody ? `${DRAFT_TAIL_PREFIX}${plainBody}` : ''
  return { html, plain }
}

/** Concise tool/plan progress line suitable for a Telegram draft preview. */
export function formatActivityDraftText(event: Pick<ActivityEvent, 'text' | 'steps'>): string {
  const line = event.text?.trim()
  if (line) {
    return line
  }
  const activeStep =
    event.steps?.find((step) => step.status === 'in_progress') ??
    event.steps?.find((step) => step.status === 'pending')
  return activeStep?.title.trim() ?? ''
}

/** Extracts the newest root assistant prose from live items while withholding growing NO_REPLY markers. */
export function extractLiveAssistantProse(
  items: readonly AgentJournalRenderItem[]
): { itemId: string; text: string } | null {
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i]
    if (!item) {
      continue
    }
    const raw = rootAssistantProse(item)
    if (!raw.trim()) {
      continue
    }
    const filtered = quietBotAnswer(raw, {
      botAnswer: true,
      streaming: true,
      inAutomationTurn: false,
      inActingTurn: false
    }).words.trim()
    if (filtered) {
      return { itemId: item.itemId, text: filtered }
    }
  }
  return null
}
