import { HTML_BLOCK_TAG } from '../../../../../src/shared/markdown/markdown-code-span-scanner'
import { closesFence, openingFence } from './markdown-code-fence'
import { isTableSeparator } from './markdown-table-rows'

// Keep a lazy underline as paragraph text without rewriting the contents of a possible code span.
export type ListBlockLine = string | { literal: string }
export const listLineText = (line: ListBlockLine) =>
  typeof line === 'string' ? line : line.literal

/** One list line, with its marker read and its nesting resolved against the lines around it. */
export type ParsedListItem = {
  indent: number
  extraIndent?: number
  ordered: boolean
  orderedNumber: number | null
  /** Whether the item's checkbox is ticked, or null when it is not a task at all. */
  task: boolean | null
  text: string
  /** Indent of the leftmost wrapped line, measured from the marker's content column; negative for a lazy one. */
  wrapIndent?: number
  /** The item's own lines, first included, when they hold a fence or a block after a blank line. */
  blockSource?: ListBlockLine[]
  /** An empty item written with nothing after its marker, so it saves the same way. */
  bareMarker?: boolean
  /** A nested item with a blank line above it, written back so its list stays loose. */
  blankBefore?: boolean
  children: ListChild[]
}

/** An item's blocks after one of its nested lists, kept in order among its children. */
export type BlocksAfterList = { blocksAfterList: ListBlockLine[] }

export type ListChild = ParsedListItem | BlocksAfterList

export function isBlocksAfterList(child: ListChild): child is BlocksAfterList {
  return 'blocksAfterList' in child
}

/** A tab indents as far as four spaces, so mixed indentation still nests the way it looks. */
export function indentationWidth(value: string): number {
  return value.replace(/\t/g, '    ').length
}

export function isThematicBreak(line: string): boolean {
  return /^\s*([-*_])[ \t]*(?:\1[ \t]*){2,}$/.test(line)
}

export const SETEXT_UNDERLINE = /^ {0,3}(?:=+|-+)[ \t]*$/

export const HEADING_LINE = /^ {0,3}(#{1,6})[^\S\r\n\u2028\u2029]+([\s\S]+)$/

/** Whether this line starts its own block instead of continuing a paragraph or table. */
export function isBlockStart(line: string, inParagraph = false): boolean {
  // Only a list starting at one, or a numbered checklist, can interrupt a paragraph.
  if (inParagraph && /^\s*(?!0*1[.)])\d+[.)]/.test(line)) {
    return typeof parseListLine(line)?.task === 'boolean'
  }
  const heading = line.match(HEADING_LINE)
  return (
    Boolean(heading && heading[2]!.trim()) ||
    /^(?: {0,3}>|\s*(?:[-*+]|\d+[.)])[^\S\r\n\u2028\u2029]+)/.test(line) ||
    openingFence(line) !== null ||
    isThematicBreak(line)
  )
}

// A top-level bullet whose text would read as a rule (`- --`) saves with a CommonMark backslash escape (`- \--`).
// Leading backslashes are ignored in the check so a typed `\--` gains one too and reads back unchanged.
function bulletReadsAsRule(text: string): boolean {
  return isThematicBreak(`- ${(text.split('\n', 1)[0] ?? '').replace(/^\\+/, '')}`)
}

export function escapeBulletRuleText(text: string): string {
  return bulletReadsAsRule(text) ? `\\${text}` : text
}

function unescapeBulletRuleText(text: string): string {
  return text.startsWith('\\') && bulletReadsAsRule(text) ? text.slice(1) : text
}

// Only an item's owner knows if an indented rule belongs to its blocks.
export function parseListLine(line: string): ParsedListItem | null {
  const match = line.match(/^(\s*)((?:[-*+])|(?:\d+[.)]))[^\S\r\n\u2028\u2029]+([\s\S]+)$/)
  if (!match || (!match[1] && isThematicBreak(line))) {
    return null
  }
  const marker = match[2] ?? ''
  const rawText = match[3] ?? ''
  const task = rawText.match(/^\[([ xX])\](?:[^\S\r\n\u2028\u2029]+([\s\S]*))?$/)
  const ordered = /^\d/.test(marker)
  return {
    indent: indentationWidth(match[1] ?? ''),
    ordered,
    orderedNumber: ordered ? Number.parseInt(marker, 10) : null,
    task: task ? task[1]!.toLowerCase() === 'x' : null,
    text: task ? (task[2] ?? '') : rawText,
    children: []
  }
}

function parseEmptyItem(line: string): ParsedListItem | null {
  // parseListLine reads a marker with more whitespace after it.
  const match = line.match(/^([ \t]*)([-*+]|\d{1,9}[.)])[ \t]?$/)
  if (!match) {
    return null
  }
  const ordered = /^\d/.test(match[2]!)
  return {
    indent: indentationWidth(match[1]!),
    ordered,
    orderedNumber: ordered ? Number.parseInt(match[2]!, 10) : null,
    task: null,
    text: '',
    bareMarker: !/[ \t]$/.test(line),
    children: []
  }
}

function areSiblings(a: ParsedListItem, b: ParsedListItem | null | undefined): boolean {
  return a.indent === b?.indent && a.ordered === b.ordered
}

/** The line after the consecutive empty sibling markers starting at `index`. */
export function emptyRunEnd(lines: string[], index: number): number {
  const first = parseEmptyItem(lines[index] ?? '')
  let end = index
  while (first && end < lines.length && areSiblings(first, parseEmptyItem(lines[end]!))) {
    end += 1
  }
  return end
}

// A marker with no text is an empty item only in a list with a written item; alone it stays text.
function parseEmptySibling(
  lines: string[],
  index: number,
  levels: readonly { item?: ParsedListItem }[] = []
): ParsedListItem | null {
  const item = parseEmptyItem(lines[index] ?? '')
  if (!item) {
    return null
  }
  const inList = levels.some((level) => areSiblings(item, level.item))
  const end = inList ? index + 1 : emptyRunEnd(lines, index)
  let below = end
  while (below < lines.length && !lines[below]!.trim()) {
    below += 1
  }
  const next = lines[below] ?? ''
  const written = parseListLine(next)
  // This reader would misread indented text below an empty item, even past a blank line, so leave the source as text.
  if (leadingIndentWidth(next) > item.indent && !written) {
    return null
  }
  return inList || (below === end && areSiblings(item, written)) ? item : null
}

/** Whether a list begins with empty items above its first written one. */
export function opensWithEmptyItem(lines: string[], index: number): boolean {
  return parseEmptySibling(lines, index) !== null
}

/** Which of the three list shapes an item belongs to; a run of one kind becomes one list. */
export function listKind(item: ParsedListItem): 'task' | 'ol' | 'ul' {
  if (item.task !== null) {
    return 'task'
  }
  return item.ordered ? 'ol' : 'ul'
}

export function leadingIndentWidth(line: string): number {
  return indentationWidth(line.match(/^[ \t]*/)?.[0] ?? '')
}

/** The column the marker's content starts at, or null when the line has no marker followed by a space or tab. */
export function markerContentColumn(line: string): number | null {
  const marker = line.match(/^(\s*)((?:[-*+]|\d+[.)])[ \t]+)/)
  // A tab after the marker reaches the next tab stop: `-\t` puts the content at column 4, not 5.
  const stop = (column: number, char: string) => column + (char === '\t' ? 4 - (column % 4) : 1)
  return marker ? Array.from(marker[2]!).reduce(stop, indentationWidth(marker[1]!)) : null
}

/** Trims a quote's text but keeps a first marker's indent: the lines under it are measured from its column. */
export function trimQuoteText(text: string): string {
  return (text.match(/^ {1,3}(?=(?:[-*+]|\d+[.)])[ \t])/)?.[0] ?? '') + text.trim()
}

function removeIndentation(line: string, width: number): string {
  let index = 0
  let removed = 0
  while (index < line.length && removed < width) {
    if (line[index] === ' ') {
      removed += 1
    } else if (line[index] === '\t') {
      removed += 4 - (removed % 4)
    } else {
      break
    }
    index += 1
  }
  return ' '.repeat(Math.max(0, removed - width)) + line.slice(index)
}

export function startsItemBlock(content: string, next: string, allowSetext = false): boolean {
  if (leadingIndentWidth(content) >= 4) {
    return false
  }
  const line = content.trimStart()
  const heading = line.match(HEADING_LINE)
  return (
    Boolean(heading && heading[2]!.trim()) ||
    line.startsWith('>') ||
    isThematicBreak(line) ||
    (allowSetext && SETEXT_UNDERLINE.test(content)) ||
    isTableSeparator(line, next)
  )
}

// CommonMark HTML blocks of types 1-6 interrupt a paragraph, so they end the wrapped lines; an inline tag such as `<img>` cannot.
export const HTML_BLOCK_OPEN = new RegExp(
  `^<(?:(?:script|pre|style|textarea)(?:[ \\t>]|$)|!--|\\?|![A-Za-z]|!\\[CDATA\\[|/?(?:${HTML_BLOCK_TAG})(?:[ \\t>]|/>|$))`,
  'i'
)

function opensHtmlBlock(content: string): boolean {
  return leadingIndentWidth(content) < 4 && HTML_BLOCK_OPEN.test(content.trimStart())
}

// Indented code (a tab before a row may be list indent), display math, or an empty heading or list marker.
const ENDS_TABLE = /^(?: {4}| {0,3}(?:\t[^|]*$|\$\$[^|]*$|(?:#{1,6}|[-*+]|\d{1,9}[.)])[ \t]*$))/

// A footnote definition, or a line holding just one tag.
const ENDS_TABLE_AS_GFM = /^ {0,3}(?:\[\^[^\]\s]+\]:|<\/?[a-z][a-z\d-]*(?:\s[^<>|]*)?\/?>[ \t]*$)/i

/** Whether the table above ends before this line; a row needs no pipe. */
export function endsTableBody(line: string): boolean {
  return (
    !line.trim() ||
    isBlockStart(line) ||
    ENDS_TABLE.test(line) ||
    ENDS_TABLE_AS_GFM.test(line) ||
    opensHtmlBlock(line)
  )
}

// Whether a line starts a block, so it cannot continue the paragraph above it as a wrapped or lazy line.
function interruptsParagraph(line: string, next: string, width = Infinity): boolean {
  const text = line.trim()
  return (
    !text ||
    parseListLine(line) !== null ||
    openingFence(text) !== null ||
    (HTML_BLOCK_OPEN.test(text) && leadingIndentWidth(line) < width) ||
    /^(?:[-*+]|\d+[.)])$/.test(text) ||
    (leadingIndentWidth(line) < width + 4 && startsItemBlock(text, next))
  )
}

// Wrapped text alone uses the inline reader.
function listItemBlocks(
  lines: string[],
  startIndex: number,
  item: ParsedListItem,
  followsQuote: (line: number) => boolean
): { source: ListBlockLine[]; nextIndex: number } | null {
  const width = markerContentColumn(lines[startIndex] ?? '')
  if (
    width === null ||
    /^\[[ xX]\]$/.test(item.text) ||
    (item.task !== null && (!item.text.trim() || openingFence(item.text)))
  ) {
    return null
  }
  return readItemBlocks(lines, startIndex, width, item.text, followsQuote, false)
}

// Lines indented to `width` after `startIndex` join `first` as blocks; the after-list read starts here too.
function readItemBlocks(
  lines: string[],
  startIndex: number,
  width: number,
  first: string,
  followsQuote: (line: number) => boolean,
  belowHtml: boolean
): { source: ListBlockLine[]; nextIndex: number } | null {
  const body: ListBlockLine[] = [first]
  let fence = openingFence(first)
  let hasBlocks = fence !== null || (!first && (followsQuote(startIndex + 1) || belowHtml))
  let paragraphOpen = Boolean(first.trim()) && !fence && !isBlockStart(first)
  let table = false
  let delimiterAt = -1
  let index = startIndex + 1
  let end = index
  while (index < lines.length) {
    const line = lines[index] ?? ''
    if (!line.trim()) {
      body.push(fence ? removeIndentation(line, width) : '')
      paragraphOpen = false
      table = false
      index += 1
      if (fence) {
        end = index
      }
      continue
    }
    // A lazy line can continue only an open paragraph.
    const indent = leadingIndentWidth(line)
    const lazy = indent < width
    if (lazy && (!paragraphOpen || interruptsParagraph(line, lines[index + 1] ?? ''))) {
      break
    }
    const content = lazy ? line.trimStart() : removeIndentation(line, width)
    if (!fence && parseListLine(line)) {
      break
    }
    const next = removeIndentation(lines[index + 1] ?? '', width)
    const startsBlock = !fence && !lazy && startsItemBlock(content, next, true)
    if (!fence && !table && !isBlockStart(content) && isTableSeparator(content, next)) {
      table = true
      delimiterAt = index + 1
    } else {
      table = table && (index === delimiterAt || !endsTableBody(content))
    }
    // After a nested list, an HTML line has no text above it to join.
    const htmlBlock = !fence && opensHtmlBlock(content)
    hasBlocks ||= !first && htmlBlock
    hasBlocks ||= startsBlock || (!fence && !(lines[index - 1] ?? '').trim())
    body.push(lazy && SETEXT_UNDERLINE.test(content) ? { literal: content } : content)
    const inFence = fence !== null
    if (fence) {
      if (closesFence(content, fence.fence)) {
        fence = null
      }
    } else {
      fence = openingFence(content)
      hasBlocks ||= fence !== null
    }
    paragraphOpen =
      !inFence &&
      !fence &&
      !table &&
      !htmlBlock &&
      (paragraphOpen || indent < width + 4) &&
      (!startsBlock || (content.trimStart().startsWith('>') && !followsQuote(index + 1)))
    index += 1
    end = index
  }
  if (!hasBlocks) {
    return null
  }
  return { source: body.slice(0, end - startIndex), nextIndex: end }
}

// A wrapped line keeps its indent, so one the source left outside the item (a front matter key) stays out.
function joinWrappedLines(lines: string[], startIndex: number, item: ParsedListItem): number {
  let index = startIndex + 1
  const width = markerContentColumn(lines[startIndex] ?? '')
  if (width === null || !item.text.trim() || (item.task === null && openingFence(item.text))) {
    return index
  }
  let belowHtml = false
  for (; index < lines.length; index += 1) {
    const line = lines[index] ?? ''
    if (
      (belowHtml && leadingIndentWidth(line) < width) ||
      interruptsParagraph(line, lines[index + 1] ?? '', width)
    ) {
      break
    }
    belowHtml ||= opensHtmlBlock(removeIndentation(line, width))
  }
  const wrapped = lines.slice(startIndex + 1, index)
  if (wrapped.length) {
    const least = wrapped.map(leadingIndentWidth).reduce((a, b) => Math.min(a, b))
    item.wrapIndent = least - width
    item.text = [item.text, ...wrapped.map((line) => removeIndentation(line, least))].join('\n')
  }
  return index
}

// Whether an HTML line stands above `index` with no blank line between, so the item it is in cannot take a line left of its text.
function followsHtmlLine(lines: string[], index: number, start: number): boolean {
  for (let above = index - 1; above >= start && lines[above]!.trim(); above -= 1) {
    if (HTML_BLOCK_OPEN.test(lines[above]!.trimStart())) {
      return true
    }
  }
  return false
}

// Parse contiguous list run with stack: indent can drop several levels and caller needs end index to resume block parsing.
export function parseListTree(
  lines: string[],
  startIndex: number,
  followsQuote: (line: number) => boolean
): { items: ListChild[]; nextIndex: number } {
  type ListLevel = {
    indent: number
    column: number
    item?: ParsedListItem
    children: ListChild[]
  }
  const root: ListLevel = { indent: -1, column: Infinity, children: [] }
  const stack: ListLevel[] = [root]
  let index = startIndex
  let topColumn = Infinity
  let readFrom = startIndex
  while (index < lines.length) {
    let next = index
    while (next < lines.length && !(lines[next] ?? '').trim()) {
      next += 1
    }
    const line = lines[next] ?? ''
    const item = parseListLine(line) ?? parseEmptySibling(lines, next, stack)
    const belowHtml =
      next === index &&
      (!item || item.indent < stack.at(-1)!.column) &&
      followsHtmlLine(lines, index, readFrom)
    // Fences and other paragraph interruptions can follow a nested list without a blank line.
    const followsList =
      belowHtml ||
      next !== index ||
      followsQuote(next) ||
      openingFence(line.trimStart()) ||
      HTML_BLOCK_OPEN.test(line.trimStart()) ||
      startsItemBlock(line.trimStart(), lines[next + 1] ?? '')
    let depth = followsList && !item ? stack.length - 1 : 0
    while (depth > 0 && stack[depth]!.column > leadingIndentWidth(line)) {
      depth -= 1
    }
    const owner = stack[depth]!
    // This reader nests a sub-list short of the owner's content too, but CommonMark does not.
    const afterList =
      owner.item && (stack[depth + 1]?.indent ?? -1) >= owner.column
        ? readItemBlocks(lines, next - 1, owner.column, '', followsQuote, belowHtml)
        : null
    if (afterList) {
      stack.length = depth + 1
      owner.children.push({
        blocksAfterList: next > index ? afterList.source : afterList.source.slice(1)
      })
      readFrom = next
      index = afterList.nextIndex
      continue
    }
    // After a blank line only a list line reaching the top item's content nests; rules stay out.
    if (!item || (next > index && (item.indent < topColumn || isThematicBreak(line)))) {
      break
    }
    item.blankBefore = next > index
    index = next
    readFrom = next
    // An HTML line has no text for a shorter marker to nest under.
    const endsLevel = ({ indent, column }: ListLevel) =>
      item.indent <= indent || (belowHtml && item.indent < column)
    while (stack.length > 1 && endsLevel(stack.at(-1)!)) {
      stack.pop()
    }
    const column = markerContentColumn(line) ?? Infinity
    if (stack.length === 1) {
      topColumn = column
    }
    // Why: the writer escapes rule-like bullet text by depth, so unescape by depth too, not by indentation.
    if (stack.length === 1 && listKind(item) === 'ul') {
      item.text = unescapeBulletRuleText(item.text)
    }
    const ownerLevel = stack.at(-1)!
    if (item.indent > ownerLevel.column && item.indent <= ownerLevel.column + 3) {
      item.extraIndent = item.indent - ownerLevel.column
    }
    ownerLevel.children.push(item)
    stack.push({ indent: item.indent, column, item, children: item.children })
    const blocks = listItemBlocks(lines, index, item, followsQuote)
    if (blocks) {
      item.blockSource = blocks.source
    }
    index = blocks?.nextIndex ?? joinWrappedLines(lines, index, item)
  }
  return { items: root.children, nextIndex: index }
}
