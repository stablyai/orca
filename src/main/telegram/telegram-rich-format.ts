// Centralized Telegram Rich Message routing policy, official limit validation, and fallback rules.
import { TelegramApiError } from './telegram-api-types'
import { TELEGRAM_MAX_MESSAGE_CHARS } from './telegram-format'
import {
  parseMarkdownToRichBlocks,
  TELEGRAM_RICH_COLLAPSIBLE_CODE_MIN_CHARS,
  TELEGRAM_RICH_COLLAPSIBLE_CODE_MIN_LINES,
  TELEGRAM_RICH_COLLAPSIBLE_QUOTE_MIN_CHARS,
  TELEGRAM_RICH_COLLAPSIBLE_QUOTE_MIN_LINES,
  TELEGRAM_RICH_MAX_NESTING_DEPTH
} from './telegram-rich-blocks'
import { measureRichText } from './telegram-rich-inline'
import {
  TELEGRAM_RICH_COMPACT_TABLE_MIN_COLUMNS,
  TELEGRAM_RICH_MAX_TABLE_COLUMNS
} from './telegram-rich-tables'
import type { TelegramInputRichBlock, TelegramRichText } from './telegram-rich-types'

// Official Telegram Bot API Rich Message limits.
export const TELEGRAM_RICH_MAX_CHARS = 32_768
export const TELEGRAM_RICH_MAX_BLOCKS = 500
export const TELEGRAM_RICH_LONG_REPLY_MIN_CHARS = TELEGRAM_MAX_MESSAGE_CHARS

export {
  TELEGRAM_RICH_COLLAPSIBLE_CODE_MIN_CHARS,
  TELEGRAM_RICH_COLLAPSIBLE_CODE_MIN_LINES,
  TELEGRAM_RICH_COLLAPSIBLE_QUOTE_MIN_CHARS,
  TELEGRAM_RICH_COLLAPSIBLE_QUOTE_MIN_LINES,
  TELEGRAM_RICH_COMPACT_TABLE_MIN_COLUMNS,
  TELEGRAM_RICH_MAX_NESTING_DEPTH,
  TELEGRAM_RICH_MAX_TABLE_COLUMNS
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

export type TelegramRichStats = {
  textChars: number
  blockCount: number
  maxDepth: number
}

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

/** Measures total text characters, total counted blocks (incl. list items/table rows), and depth. */
export function measureRichBlocks(
  blocks: readonly TelegramInputRichBlock[],
  depth = 0
): TelegramRichStats {
  let textChars = 0
  let blockCount = 0
  let maxDepth = depth
  const addText = (text: TelegramRichText | undefined, baseDepth: number) => {
    if (text === undefined) {
      return
    }
    const m = measureRichText(text)
    textChars += m.chars
    maxDepth = Math.max(maxDepth, baseDepth + m.depth)
  }
  const addInner = (innerBlocks: readonly TelegramInputRichBlock[], baseDepth: number) => {
    const inner = measureRichBlocks(innerBlocks, baseDepth)
    textChars += inner.textChars
    blockCount += inner.blockCount
    maxDepth = Math.max(maxDepth, inner.maxDepth)
  }
  for (const block of blocks) {
    blockCount += 1
    const blockDepth = depth + 1
    maxDepth = Math.max(maxDepth, blockDepth)
    if (
      block.type === 'paragraph' ||
      block.type === 'heading' ||
      block.type === 'pre' ||
      block.type === 'footer'
    ) {
      addText(block.text, blockDepth)
    } else if (block.type === 'list') {
      for (const item of block.items) {
        blockCount += 1
        addInner(item.blocks, blockDepth + 1)
      }
    } else if (block.type === 'blockquote' || block.type === 'expandable_blockquote') {
      addText(block.credit, blockDepth)
      addInner(block.blocks, blockDepth)
    } else if (block.type === 'details') {
      addText(block.summary, blockDepth)
      addInner(block.blocks, blockDepth)
    } else if (block.type === 'table') {
      addText(block.caption, blockDepth)
      for (const row of block.cells) {
        blockCount += 1
        for (const cell of row) {
          addText(cell.text, blockDepth + 1)
        }
      }
    }
  }
  return { textChars, blockCount, maxDepth }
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
  const { blocks, features } = parseMarkdownToRichBlocks(normalized)
  if (features.exceededParseDepth) {
    return { useRich: false, reason: 'exceeds_depth_limit' }
  }
  if (features.hasOversizedTable) {
    return { useRich: false, reason: 'table_too_wide' }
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
  const stats = measureRichBlocks(blocks)
  if (stats.textChars > TELEGRAM_RICH_MAX_CHARS) {
    return { useRich: false, reason: 'exceeds_char_limit' }
  }
  if (stats.blockCount > TELEGRAM_RICH_MAX_BLOCKS) {
    return { useRich: false, reason: 'exceeds_block_limit' }
  }
  if (stats.maxDepth > TELEGRAM_RICH_MAX_NESTING_DEPTH) {
    return { useRich: false, reason: 'exceeds_depth_limit' }
  }
  if (features.hasTable) {
    return { useRich: true, reason: 'table', richMessage: { blocks }, stats }
  }
  if (features.hasCollapsibleBlock) {
    return { useRich: true, reason: 'collapsible_block', richMessage: { blocks }, stats }
  }
  const isLong =
    normalized.length > TELEGRAM_RICH_LONG_REPLY_MIN_CHARS ||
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

/** True when a sendRichMessage API error should transparently fall back to HTML / reply.md. */
export function shouldFallbackFromRichMessageError(error: unknown): error is TelegramApiError {
  if (!(error instanceof TelegramApiError)) {
    return false
  }
  if (error.kind === 'rate_limit' || error.kind === 'unauthorized' || error.kind === 'network') {
    return false
  }
  return (
    error.httpStatus === 400 ||
    error.httpStatus === 403 ||
    error.httpStatus === 404 ||
    error.httpStatus === 501 ||
    error.kind === 'entity_parse'
  )
}
