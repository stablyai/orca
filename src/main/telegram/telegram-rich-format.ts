// Centralized Telegram Rich Message routing policy, official limit validation, and fallback rules.
import { TelegramApiError } from './telegram-api-types'
import { TELEGRAM_MAX_MESSAGE_CHARS } from './telegram-format'
import {
  parseMarkdownToRichBlocks,
  TELEGRAM_RICH_COLLAPSIBLE_CODE_MIN_CHARS,
  TELEGRAM_RICH_COLLAPSIBLE_CODE_MIN_LINES,
  TELEGRAM_RICH_COLLAPSIBLE_QUOTE_MIN_CHARS,
  TELEGRAM_RICH_COLLAPSIBLE_QUOTE_MIN_LINES
} from './telegram-rich-blocks'
import {
  measureRichBlocks,
  TELEGRAM_RICH_MAX_BLOCKS,
  TELEGRAM_RICH_MAX_CHARS,
  TELEGRAM_RICH_MAX_NESTING_DEPTH,
  TELEGRAM_RICH_MAX_PAYLOAD_BYTES,
  TELEGRAM_RICH_MAX_TEXT_NODES,
  type TelegramRichMeasureResult,
  type TelegramRichStats
} from './telegram-rich-metrics'
import {
  TELEGRAM_RICH_COMPACT_TABLE_MIN_COLUMNS,
  TELEGRAM_RICH_MAX_TABLE_COLUMNS
} from './telegram-rich-tables'
import type { TelegramInputRichBlock } from './telegram-rich-types'

export const TELEGRAM_RICH_MAX_RAW_BYTES = 512 * 1024
export const TELEGRAM_RICH_LONG_REPLY_MIN_CHARS = TELEGRAM_MAX_MESSAGE_CHARS

export {
  measureRichBlocks,
  TELEGRAM_RICH_COLLAPSIBLE_CODE_MIN_CHARS,
  TELEGRAM_RICH_COLLAPSIBLE_CODE_MIN_LINES,
  TELEGRAM_RICH_COLLAPSIBLE_QUOTE_MIN_CHARS,
  TELEGRAM_RICH_COLLAPSIBLE_QUOTE_MIN_LINES,
  TELEGRAM_RICH_COMPACT_TABLE_MIN_COLUMNS,
  TELEGRAM_RICH_MAX_BLOCKS,
  TELEGRAM_RICH_MAX_CHARS,
  TELEGRAM_RICH_MAX_NESTING_DEPTH,
  TELEGRAM_RICH_MAX_PAYLOAD_BYTES,
  TELEGRAM_RICH_MAX_TABLE_COLUMNS,
  TELEGRAM_RICH_MAX_TEXT_NODES,
  type TelegramRichMeasureResult,
  type TelegramRichStats
}

export type TelegramRichSelectionReason = 'table' | 'collapsible_block' | 'long_structured_reply'

export type TelegramRichSkipReason =
  | 'empty'
  | 'plain_short_reply'
  | 'unstructured_long_reply'
  | 'exceeds_char_limit'
  | 'exceeds_block_limit'
  | 'exceeds_depth_limit'
  | 'table_too_wide'
  | 'table_row_overflow'

export type TelegramRichDecision =
  | {
      useRich: true
      reason: TelegramRichSelectionReason
      richMessage: { blocks: TelegramInputRichBlock[] }
      stats: TelegramRichStats
    }
  | {
      useRich: false
      reason: TelegramRichSkipReason
    }

export type BuildTelegramRichMessageOptions = {
  footerText?: string
  htmlChunks?: readonly string[]
}

/** Evaluates Markdown against the centralized routing policy and official Rich Message limits. */
export function evaluateTelegramRichMessage(
  markdown: string,
  options: BuildTelegramRichMessageOptions = {}
): TelegramRichDecision {
  const normalized = markdown.replace(/\r\n?/g, '\n').trim()
  if (!normalized) {
    return { useRich: false, reason: 'empty' }
  }
  if (Buffer.byteLength(normalized, 'utf8') > TELEGRAM_RICH_MAX_RAW_BYTES) {
    return { useRich: false, reason: 'exceeds_char_limit' }
  }
  const { blocks, features } = parseMarkdownToRichBlocks(normalized)
  if (features.exceededParseDepth) {
    return { useRich: false, reason: 'exceeds_depth_limit' }
  }
  if (features.hasOversizedTable) {
    return { useRich: false, reason: 'table_too_wide' }
  }
  if (features.hasOverBudgetTable) {
    return { useRich: false, reason: 'exceeds_block_limit' }
  }
  if (features.hasLossyTable) {
    return { useRich: false, reason: 'table_row_overflow' }
  }
  if (blocks.length === 0) {
    return { useRich: false, reason: 'empty' }
  }
  const footer = options.footerText?.trim()
  if (footer) {
    blocks.push({ type: 'footer', text: footer })
  }
  const measured = measureRichBlocks(blocks)
  if (!measured.ok) {
    return { useRich: false, reason: measured.reason }
  }
  if (Buffer.byteLength(JSON.stringify({ blocks }), 'utf8') > TELEGRAM_RICH_MAX_PAYLOAD_BYTES) {
    return { useRich: false, reason: 'exceeds_char_limit' }
  }
  const { stats } = measured
  if (features.hasTable) {
    return { useRich: true, reason: 'table', richMessage: { blocks }, stats }
  }
  if (features.hasCollapsibleBlock) {
    return { useRich: true, reason: 'collapsible_block', richMessage: { blocks }, stats }
  }
  const isLong =
    Buffer.byteLength(normalized, 'utf8') > TELEGRAM_RICH_LONG_REPLY_MIN_CHARS ||
    (options.htmlChunks !== undefined && options.htmlChunks.length > 1)
  if (isLong) {
    return features.hasStructure
      ? { useRich: true, reason: 'long_structured_reply', richMessage: { blocks }, stats }
      : { useRich: false, reason: 'unstructured_long_reply' }
  }
  return { useRich: false, reason: 'plain_short_reply' }
}

/** Returns an InputRichMessage blocks payload when Rich Messages should be used, else null. */
export function buildTelegramRichMessage(
  markdown: string,
  options?: BuildTelegramRichMessageOptions
): { blocks: TelegramInputRichBlock[] } | null {
  const decision = evaluateTelegramRichMessage(markdown, options)
  return decision.useRich ? decision.richMessage : null
}

/** Centralized policy predicate for choosing sendRichMessage over HTML / reply.md. */
export function shouldSendRichMessage(markdown: string, htmlChunks?: readonly string[]): boolean {
  return evaluateTelegramRichMessage(markdown, { htmlChunks }).useRich
}

const FALLBACK_HTTP_STATUSES = new Set([400, 403, 404, 405, 413, 501])

/** True when a sendRichMessage API error should transparently fall back to HTML / reply.md. */
export function shouldFallbackFromRichMessageError(error: unknown): error is TelegramApiError {
  if (!(error instanceof TelegramApiError)) {
    return false
  }
  if (
    error.kind === 'rate_limit' ||
    error.kind === 'unauthorized' ||
    error.kind === 'network' ||
    error.httpStatus === 429 ||
    error.httpStatus === 401
  ) {
    return false
  }
  return (
    FALLBACK_HTTP_STATUSES.has(error.httpStatus) ||
    (error.errorCode !== undefined && FALLBACK_HTTP_STATUSES.has(error.errorCode)) ||
    error.kind === 'entity_parse'
  )
}
