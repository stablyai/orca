import {
  createMarkdownFenceRangeCursor,
  createMarkdownFenceTracker,
  getMarkdownFenceRanges
} from '#shared/markdown/markdown-fence-scanner'
import {
  createMarkdownCodeSpanScanner,
  skipMarkdownBacktickRun
} from '#shared/markdown/markdown-code-span-scanner'
import { createInlineHtmlEndFinder } from './markdown-inline-html-scanner'
import { encodeMarkdownSourceLinkDestination } from './markdown-link-destination'
import { createMarkdownOpenParagraphReader } from './markdown-open-paragraph'
import { isWhitespaceCode } from '#shared/text/whitespace-code'

type ReferenceLinkDefinition = {
  label: string
  title: string | null
  url: string
}

// Unrolled label loop: an alternation overflows the regex stack on multi-megabyte lines.
const REFERENCE_DEFINITION_PATTERN =
  /^ {0,3}\[((?!\])[^[\]\\]*(?:\\.[^[\]\\]*)*)\]:[ \t]*(<[^>\n]+>|[^\s]+)(?:[ \t]+(?:"([^"]*)"|'([^']*)'|\(([^)]*)\)))?[ \t]*$/

// A line marked can drop below a kept definition: its title, or a quoted definition.
const DROPPABLE_NEXT_LINE = /^[ \t>]*["'(]|^[ \t]*>[ \t>]*\[/

// Unrolled loops and the lookahead keep long whitespace runs and data URIs from backtracking.
const DESTINATION_TEXT = String.raw`[^\s()<>\\]*(?:\\\S[^\s()<>\\]*)*`
// Every unclosed link is scanned this deep, so the limit stays small.
const MAX_DESTINATION_PAREN_DEPTH = 3
let balancedDestination = DESTINATION_TEXT
for (let depth = 0; depth < MAX_DESTINATION_PAREN_DEPTH; depth += 1) {
  balancedDestination = String.raw`${DESTINATION_TEXT}(?:\(${balancedDestination}\)${DESTINATION_TEXT})*`
}
const LINK_DESTINATION = String.raw`<[^<>\n]*>|(?=[^\s)])${balancedDestination}`
const LINK_TITLE_SEPARATOR = /[ \t]+(?:\r?\n[ \t]*)?|\r?\n[ \t]*/
const LINK_TITLE =
  /"[^"\\]*(?:\\[^][^"\\]*)*"|'[^'\\]*(?:\\[^][^'\\]*)*'|\([^()\\]*(?:\\[^][^()\\]*)*\)/
const AUTOLINK = /<[A-Za-z][A-Za-z\d+.-]+:[^\s<>]*>/

// Matches from a link text's closing bracket through its closing parenthesis, or a whole autolink.
const LINK_TARGET_PATTERN = new RegExp(
  `\\]\\([ \\t]*(?:(?:${LINK_DESTINATION})(?:(?:${LINK_TITLE_SEPARATOR.source})(?:${LINK_TITLE.source}))?[ \\t]*)?\\)|${AUTOLINK.source}`,
  'y'
)

const TABLE_DELIMITER_ROW =
  /^(?=[^\n]*[:|])[ \t]*(?:\|[ \t]*)?:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*(?:\|[ \t]*)?$/
const TABLE_LINE_CONTAINER_PREFIX = /^[ \t>]*(?:(?:[*+-]|\d{1,9}[.)])[ \t][ \t>]*)*/
const HTML_LINE_BREAK_PREFIX = /^<br\s*\/?>/i

const stripTableLinePrefix = (line: string): string => line.replace(TABLE_LINE_CONTAINER_PREFIX, '')

function collectPipeTableRowStarts(
  markdown: string,
  isInsideFence: (index: number) => boolean
): Set<number> {
  const rowStarts = new Set<number>()
  const lines: { start: number; stripped: string | null }[] = []
  forEachReferenceDefinitionLine(markdown, (line, _newline, start) => {
    lines.push({ start, stripped: isInsideFence(start) ? null : stripTableLinePrefix(line) })
  })
  for (let i = 0; i + 1 < lines.length; i += 1) {
    const head = lines[i].stripped
    const delim = lines[i + 1].stripped
    if (!head?.includes('|') || !delim || !TABLE_DELIMITER_ROW.test(delim)) {
      continue
    }
    rowStarts.add(lines[i].start)
    let end = i + 2
    while (end < lines.length && lines[end].stripped?.includes('|')) {
      rowStarts.add(lines[end].start)
      end += 1
    }
    i = end - 1
  }
  return rowStarts
}

function isLeadingTableCellCheckboxMarker(
  md: string,
  open: number,
  close: number,
  getRows: () => Set<number>
): boolean {
  const ch = md[open + 1]
  const after = md[close + 1]
  if (
    close !== open + 2 ||
    (ch !== ' ' && ch !== 'x' && ch !== 'X') ||
    (after !== undefined &&
      !/[ \t\r\n|]/.test(after) &&
      !(after === '<' && HTML_LINE_BREAK_PREFIX.test(md.slice(close + 1, close + 10))))
  ) {
    return false
  }
  const lineStart = open === 0 ? 0 : md.lastIndexOf('\n', open - 1) + 1
  let cursor = open - 1
  while (cursor >= lineStart && (md[cursor] === ' ' || md[cursor] === '\t')) {
    cursor -= 1
  }
  const startsCell =
    (cursor >= lineStart && md[cursor] === '|' && !isEscaped(md, cursor)) ||
    cursor < lineStart ||
    stripTableLinePrefix(md.slice(lineStart, cursor + 1)).trim().length === 0
  return startsCell && getRows().has(lineStart)
}

function normalizeReferenceLabel(label: string): string {
  let normalized = ''
  let pendingWhitespace = false
  for (let index = 0; index < label.length; index += 1) {
    const code = label.charCodeAt(index)
    if (isWhitespaceCode(code)) {
      pendingWhitespace = normalized.length > 0
      continue
    }
    if (pendingWhitespace) {
      normalized += ' '
      pendingWhitespace = false
    }
    normalized += label.charAt(index)
  }
  return normalized.toLowerCase()
}

function unwrapReferenceUrl(rawUrl: string): string {
  return rawUrl.startsWith('<') && rawUrl.endsWith('>') ? rawUrl.slice(1, -1) : rawUrl
}

function parseReferenceDefinition(line: string): ReferenceLinkDefinition | null {
  const match = line.match(REFERENCE_DEFINITION_PATTERN)
  if (!match) {
    return null
  }

  return {
    label: normalizeReferenceLabel(match[1]),
    url: unwrapReferenceUrl(match[2]),
    title: match[3] ?? match[4] ?? match[5] ?? null
  }
}

function splitReferenceDefinitions(
  content: string,
  inlinedLabels?: ReadonlySet<string>
): {
  definitions: Map<string, ReferenceLinkDefinition>
  markdown: string
} {
  const definitions = new Map<string, ReferenceLinkDefinition>()
  const fence = createMarkdownFenceTracker()
  let markdown = ''
  let unsureDefinitions = ''
  const paragraph = inlinedLabels ? createMarkdownOpenParagraphReader(content) : null

  forEachReferenceDefinitionLine(content, (line, newline, lineStart) => {
    const isFenceLine = fence.consume(line)
    const definition = isFenceLine || fence.insideFence ? null : parseReferenceDefinition(line)
    // A definition cannot interrupt a paragraph, so an unused one there is text to keep.
    const isText =
      definition && !inlinedLabels?.has(definition.label) && paragraph?.readsAsText(line)
    if (definition && !isText) {
      definitions.set(definition.label, definition)
      return
    }

    if (isText) {
      if (paragraph?.isPlainText()) {
        markdown += line + newline
      } else {
        unsureDefinitions += line + newline
      }
      return
    }

    // If marked reads the kept line as a definition after all, it must not take this line with it.
    markdown += (DROPPABLE_NEXT_LINE.test(line) ? '' : unsureDefinitions) + line + newline
    unsureDefinitions = ''
    paragraph?.read(line, lineStart)
  })

  return { definitions, markdown: markdown + unsureDefinitions }
}

function forEachReferenceDefinitionLine(
  content: string,
  visit: (line: string, newline: string, lineStart: number) => void
): void {
  let lineStart = 0
  for (let index = 0; index <= content.length; index += 1) {
    const codeUnit = index < content.length ? content.charCodeAt(index) : 10
    if (index < content.length && codeUnit !== 10 && codeUnit !== 13) {
      continue
    }
    const hasLineEnding = index < content.length
    const hasCrLf = codeUnit === 13 && content.charCodeAt(index + 1) === 10
    const newline = hasLineEnding ? (hasCrLf ? '\r\n' : content[index]) : ''
    visit(content.slice(lineStart, index), newline, lineStart)
    if (hasCrLf) {
      index += 1
    }
    lineStart = index + 1
  }
}

function isEscaped(content: string, index: number): boolean {
  let backslashCount = 0
  for (let cursor = index - 1; cursor >= 0 && content[cursor] === '\\'; cursor -= 1) {
    backslashCount += 1
  }
  return backslashCount % 2 === 1
}

function findClosingBracket(content: string, start: number): number {
  for (let index = start; index < content.length; index += 1) {
    if (content[index] === ']' && !isEscaped(content, index)) {
      return index
    }
  }
  return -1
}

function formatInlineReferenceLink(text: string, definition: ReferenceLinkDefinition): string {
  const escapedUrl = encodeMarkdownSourceLinkDestination(definition.url)
  if (!definition.title) {
    return `[${text}](${escapedUrl})`
  }
  const escapedTitle = definition.title.replace(/["\\]/g, '\\$&')
  return `[${text}](${escapedUrl} "${escapedTitle}")`
}

// A `](` closes a link only after an unescaped `[` in the same paragraph; otherwise it is text.
function hasLinkOpener(markdown: string, closeIndex: number): boolean {
  let depth = 0
  for (let index = closeIndex - 1; index >= 0; index -= 1) {
    const char = markdown[index]
    if (char === '\n' && isAfterBlankLine(markdown, index)) {
      return false
    }
    if ((char !== '[' && char !== ']') || isEscaped(markdown, index)) {
      continue
    }
    if (char === ']') {
      depth += 1
    } else if (depth === 0) {
      return true
    } else {
      depth -= 1
    }
  }
  return false
}

function isAfterBlankLine(markdown: string, newlineIndex: number): boolean {
  let index = newlineIndex - 1
  while (index >= 0 && (markdown[index] === ' ' || markdown[index] === '\t')) {
    index -= 1
  }
  return index < 0 || markdown[index] === '\n'
}

function findLinkTargetEnd(markdown: string, index: number): number | null {
  if (markdown[index] === ']' && !hasLinkOpener(markdown, index)) {
    return null
  }
  LINK_TARGET_PATTERN.lastIndex = index
  return LINK_TARGET_PATTERN.test(markdown) ? LINK_TARGET_PATTERN.lastIndex : null
}

function replaceReferenceLinks(
  markdown: string,
  definitions: Map<string, ReferenceLinkDefinition>,
  inlinedLabels?: Set<string>
): string {
  let result = ''
  let index = 0
  const fencedRanges = getMarkdownFenceRanges(markdown)
  const isInsideFence = createMarkdownFenceRangeCursor(fencedRanges)
  const codeSpans = createMarkdownCodeSpanScanner(markdown)
  const findInlineHtmlEnd = createInlineHtmlEndFinder(markdown)
  let tableRowStarts: Set<number> | null = null
  const getTableRowStarts = (): Set<number> =>
    (tableRowStarts ??= collectPipeTableRowStarts(
      markdown,
      createMarkdownFenceRangeCursor(fencedRanges)
    ))
  // Backticks and reference labels before this offset belong to inline HTML or a link target and are literal.
  let literalBacktickEnd = 0

  while (index < markdown.length) {
    const char = markdown[index]
    const insideFence = isInsideFence(index)
    const canStartInline = !insideFence && index >= literalBacktickEnd
    if (canStartInline && (char === '<' || char === ']') && !isEscaped(markdown, index)) {
      literalBacktickEnd = findInlineHtmlEnd(index) ?? findLinkTargetEnd(markdown, index) ?? index
    }
    if (canStartInline && char === '`') {
      const spanEnd = codeSpans.findSpanEnd(index) ?? skipMarkdownBacktickRun(markdown, index)
      result += markdown.slice(index, spanEnd)
      index = spanEnd
      continue
    }
    if (!canStartInline || char !== '[' || isEscaped(markdown, index)) {
      result += markdown[index]
      index += 1
      continue
    }

    const closingTextIndex = findClosingBracket(markdown, index + 1)
    if (closingTextIndex === -1) {
      result += markdown[index]
      index += 1
      continue
    }

    const text = markdown.slice(index + 1, closingTextIndex)
    const afterText = markdown[closingTextIndex + 1]
    if (afterText === '(') {
      result += markdown[index]
      index += 1
      continue
    }

    if (afterText === '[') {
      const closingLabelIndex = findClosingBracket(markdown, closingTextIndex + 2)
      if (closingLabelIndex !== -1) {
        const rawLabel = markdown.slice(closingTextIndex + 2, closingLabelIndex)
        const label = normalizeReferenceLabel(rawLabel || text)
        const definition = definitions.get(label)
        if (definition) {
          inlinedLabels?.add(label)
          result += formatInlineReferenceLink(text, definition)
          index = closingLabelIndex + 1
          continue
        }
      }
    } else {
      const label = normalizeReferenceLabel(text)
      const definition = definitions.get(label)
      if (
        definition &&
        !isLeadingTableCellCheckboxMarker(markdown, index, closingTextIndex, getTableRowStarts)
      ) {
        inlinedLabels?.add(label)
        result += formatInlineReferenceLink(text, definition)
        index = closingTextIndex + 1
        continue
      }
    }

    result += markdown[index]
    index += 1
  }

  return result
}

export function hasMarkdownReferenceDefinitionLines(content: string): boolean {
  return splitReferenceDefinitions(content).definitions.size > 0
}

export function normalizeMarkdownReferenceLinks(content: string): string {
  const { definitions, markdown } = splitReferenceDefinitions(content)
  if (definitions.size === 0) {
    return content
  }

  // Inline shortcut references before Tiptap drops definitions, preserving links such as Linear issue mentions.
  const inlinedLabels = new Set<string>()
  const inlined = replaceReferenceLinks(markdown, definitions, inlinedLabels)
  if (inlinedLabels.size === definitions.size) {
    return inlined
  }
  const kept = splitReferenceDefinitions(content, inlinedLabels).markdown
  if (kept === markdown) {
    return inlined
  }
  const usedDefinitions = new Map([...definitions].filter(([label]) => inlinedLabels.has(label)))
  return replaceReferenceLinks(kept, usedDefinitions)
}
