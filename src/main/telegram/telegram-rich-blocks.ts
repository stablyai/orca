// Markdown -> Telegram InputRichBlock[] parser (headings, lists, tables, code, quotes, dividers).
import { readFencedCodeBlock } from './telegram-markdown-code'
import { parseInlineRichText } from './telegram-rich-inline'
import {
  isTableBodyLine,
  parseTableAlignments,
  readMarkdownTableBlock
} from './telegram-rich-tables'
import type {
  TelegramInputRichBlock,
  TelegramInputRichBlockListItem,
  TelegramInputRichBlockPreformatted
} from './telegram-rich-types'

export const TELEGRAM_RICH_MAX_NESTING_DEPTH = 16
export const TELEGRAM_RICH_COLLAPSIBLE_CODE_MIN_LINES = 14
export const TELEGRAM_RICH_COLLAPSIBLE_CODE_MIN_CHARS = 700
export const TELEGRAM_RICH_COLLAPSIBLE_QUOTE_MIN_LINES = 6
export const TELEGRAM_RICH_COLLAPSIBLE_QUOTE_MIN_CHARS = 400

export type RichBlockParseFeatures = {
  hasTable: boolean
  hasOversizedTable: boolean
  hasLossyTable: boolean
  hasCollapsibleBlock: boolean
  hasStructure: boolean
  exceededParseDepth: boolean
}

const DIVIDER_RE = /^\s*(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/
const HEADING_RE = /^(#{1,6})\s+(.+)$/
const HEADING_SIZES: readonly (1 | 2 | 3 | 4 | 5 | 6)[] = [1, 2, 3, 4, 5, 6]
const QUOTE_RE = /^\s*>\s?/
const UNORDERED_ITEM_RE = /^([ \t]*)[-*+]\s+(.+)$/
const ORDERED_ITEM_RE = /^([ \t]*)(\d+)\.\s+(.+)$/
const TASK_ITEM_RE = /^\[([ xX])\]\s+(.+)$/

/** Expands leading spaces and TABs using 4-column tab stops. */
function leadingIndent(line: string): number {
  let col = 0
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]
    if (ch !== ' ' && ch !== '\t') {
      break
    }
    col += ch === ' ' ? 1 : 4 - (col % 4)
  }
  return col
}

function matchListLine(line: string) {
  if (DIVIDER_RE.test(line)) {
    return null
  }
  const u = UNORDERED_ITEM_RE.exec(line)
  if (u) {
    return { indent: leadingIndent(line), ordered: false, content: u[2] ?? '' }
  }
  const o = ORDERED_ITEM_RE.exec(line)
  return o
    ? { indent: leadingIndent(line), ordered: true, value: Number(o[2]), content: o[3] ?? '' }
    : null
}

function isBlockStart(lines: readonly string[], i: number): boolean {
  const line = lines[i] ?? ''
  return (
    !line.trim() ||
    DIVIDER_RE.test(line) ||
    HEADING_RE.test(line) ||
    QUOTE_RE.test(line) ||
    matchListLine(line) !== null ||
    readFencedCodeBlock(lines, i) !== null ||
    (parseTableAlignments(line, lines[i + 1] ?? '') !== null && isTableBodyLine(lines[i + 2] ?? ''))
  )
}

function makeCodeBlock(
  lang: string,
  codeLines: readonly string[],
  features: RichBlockParseFeatures
): TelegramInputRichBlock | null {
  const text = codeLines.join('\n')
  if (!text) {
    return null
  }
  const pre: TelegramInputRichBlockPreformatted = {
    type: 'pre',
    text,
    ...(lang ? { language: lang } : {})
  }
  features.hasStructure = true
  if (
    codeLines.length >= TELEGRAM_RICH_COLLAPSIBLE_CODE_MIN_LINES ||
    text.length >= TELEGRAM_RICH_COLLAPSIBLE_CODE_MIN_CHARS
  ) {
    features.hasCollapsibleBlock = true
    return { type: 'expandable_blockquote', blocks: [pre] }
  }
  return pre
}

function parseList(
  lines: readonly string[],
  start: number,
  baseIndent: number,
  ordered: boolean,
  depth: number,
  features: RichBlockParseFeatures
): { items: TelegramInputRichBlockListItem[]; nextLine: number } {
  const items: TelegramInputRichBlockListItem[] = []
  let i = start
  while (i < lines.length) {
    const item = matchListLine(lines[i] ?? '')
    if (!item || item.indent !== baseIndent || item.ordered !== ordered) {
      break
    }
    const task = ordered ? null : TASK_ITEM_RE.exec(item.content.trim())
    const content = (task ? (task[2] ?? '') : item.content).trim()
    const itemBlocks: TelegramInputRichBlock[] = []
    const paraLines: string[] = content ? [content] : []
    const flushPara = (): void => {
      if (paraLines.length === 0) {
        return
      }
      itemBlocks.push({ type: 'paragraph', text: parseInlineRichText(paraLines.join('\n')) })
      paraLines.length = 0
    }
    i += 1
    while (i < lines.length) {
      const next = lines[i] ?? ''
      if (!next.trim()) {
        let k = i + 1
        while (k < lines.length && !(lines[k] ?? '').trim()) {
          k += 1
        }
        const peek = lines[k] ?? ''
        const peekIndent = leadingIndent(peek)
        if (
          k < lines.length &&
          peekIndent > baseIndent &&
          (matchListLine(peek) !== null || readFencedCodeBlock(lines, k) !== null)
        ) {
          flushPara()
          i = k
          continue
        }
        break
      }
      const nextIndent = leadingIndent(next)
      if (nextIndent <= baseIndent) {
        break
      }
      const nested = matchListLine(next)
      if (nested) {
        if (depth >= TELEGRAM_RICH_MAX_NESTING_DEPTH) {
          features.exceededParseDepth = true
          return { items, nextLine: lines.length }
        }
        flushPara()
        const sub = parseList(lines, i, nested.indent, nested.ordered, depth + 1, features)
        if (sub.items.length > 0) {
          itemBlocks.push({ type: 'list', items: sub.items })
        }
        i = sub.nextLine
        continue
      }
      const fenced = readFencedCodeBlock(lines, i)
      if (fenced) {
        flushPara()
        const codeBlock = makeCodeBlock(fenced.lang, fenced.codeLines, features)
        if (codeBlock) {
          itemBlocks.push(codeBlock)
        }
        i = fenced.nextLine
        continue
      }
      if (!isBlockStart(lines, i)) {
        paraLines.push(next.trim())
        i += 1
        continue
      }
      break
    }
    flushPara()
    if (itemBlocks.length > 0) {
      const checked = task !== null && (task[1] ?? '').toLowerCase() === 'x'
      items.push({
        blocks: itemBlocks,
        ...(task ? { has_checkbox: true as const } : {}),
        ...(checked ? { is_checked: true as const } : {}),
        ...(ordered ? { value: item.value, type: '1' as const } : {})
      })
    }
  }
  return { items, nextLine: i }
}

function parseLines(
  lines: readonly string[],
  depth: number,
  features: RichBlockParseFeatures
): TelegramInputRichBlock[] {
  if (depth > TELEGRAM_RICH_MAX_NESTING_DEPTH) {
    features.exceededParseDepth = true
    return []
  }
  const blocks: TelegramInputRichBlock[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i] ?? ''
    if (!line.trim()) {
      i += 1
      continue
    }
    const fenced = readFencedCodeBlock(lines, i)
    if (fenced) {
      const codeBlock = makeCodeBlock(fenced.lang, fenced.codeLines, features)
      if (codeBlock) {
        blocks.push(codeBlock)
      }
      i = fenced.nextLine
      continue
    }
    const table = readMarkdownTableBlock(lines, i)
    if (table) {
      if (table.kind === 'oversized') {
        features.hasOversizedTable = true
      } else if (table.kind === 'lossy_row') {
        features.hasLossyTable = true
      } else {
        features.hasTable = true
        features.hasStructure = true
        blocks.push(table.block)
      }
      i = table.nextLine
      continue
    }
    if (DIVIDER_RE.test(line)) {
      features.hasStructure = true
      blocks.push({ type: 'divider' })
      i += 1
      continue
    }
    const heading = HEADING_RE.exec(line)
    if (heading) {
      const content = (heading[2] ?? '').trim()
      if (content) {
        features.hasStructure = true
        const size = HEADING_SIZES[Math.min(5, Math.max(0, (heading[1] ?? '#').length - 1))] ?? 1
        blocks.push({ type: 'heading', size, text: parseInlineRichText(content) })
      }
      i += 1
      continue
    }
    if (QUOTE_RE.test(line)) {
      const quoteLines: string[] = []
      while (i < lines.length && QUOTE_RE.test(lines[i] ?? '')) {
        quoteLines.push((lines[i] ?? '').replace(QUOTE_RE, ''))
        i += 1
      }
      const inner = parseLines(quoteLines, depth + 1, features)
      if (inner.length > 0) {
        features.hasStructure = true
        const nonEmpty = quoteLines.filter((l) => l.trim().length > 0)
        const collapsible =
          nonEmpty.length >= TELEGRAM_RICH_COLLAPSIBLE_QUOTE_MIN_LINES ||
          nonEmpty.join('\n').length >= TELEGRAM_RICH_COLLAPSIBLE_QUOTE_MIN_CHARS
        features.hasCollapsibleBlock ||= collapsible
        blocks.push({ type: collapsible ? 'expandable_blockquote' : 'blockquote', blocks: inner })
      }
      continue
    }
    const listMatch = matchListLine(line)
    if (listMatch) {
      const parsed = parseList(lines, i, listMatch.indent, listMatch.ordered, depth + 1, features)
      if (parsed.items.length > 0) {
        features.hasStructure = true
        blocks.push({ type: 'list', items: parsed.items })
      }
      i = parsed.nextLine
      continue
    }
    const paraLines: string[] = [line]
    i += 1
    while (i < lines.length && !isBlockStart(lines, i)) {
      paraLines.push(lines[i] ?? '')
      i += 1
    }
    const joined = paraLines.join('\n').trim()
    if (joined) {
      blocks.push({ type: 'paragraph', text: parseInlineRichText(joined) })
    }
  }
  return blocks
}

export function parseMarkdownToRichBlocks(normalizedMarkdown: string): {
  blocks: TelegramInputRichBlock[]
  features: RichBlockParseFeatures
} {
  const features: RichBlockParseFeatures = {
    hasTable: false,
    hasOversizedTable: false,
    hasLossyTable: false,
    hasCollapsibleBlock: false,
    hasStructure: false,
    exceededParseDepth: false
  }
  return { blocks: parseLines(normalizedMarkdown.split('\n'), 0, features), features }
}
