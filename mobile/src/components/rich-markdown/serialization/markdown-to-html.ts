import { escapeLiteralHtml } from './markdown-escaping'
import { renderInline } from './markdown-inline-render'
import { markListBlock, renderItemInline, renderListItems } from './markdown-list-render'
import {
  endsTableBody,
  emptyRunEnd,
  isBlockStart,
  isThematicBreak,
  parseListTree,
  opensWithEmptyItem,
  trimQuoteText
} from './markdown-list-parse'
import { literalCorruptsHeading, readHeading } from './markdown-headings'
import { closesFence, openingFence } from './markdown-code-fence'
import { readIndentedCode } from './markdown-indented-code'
import type { MarkdownSource } from './markdown-lazy-quote-lines'
import { authoredQuoteSource, readBlockLines } from './markdown-lazy-quote-lines'
import { literalCorruptsCodeEntity } from './markdown-quote-escape'
import { isTableSeparator, separatorAlignment, splitTableRow } from './markdown-table-rows'
import { blockMarkdown } from './html-block-markdown'
import type { RichMarkdownEditorScope } from '../document/document-scope'

// Trailing spaces are ignored: notes saved before wrote a quote's blank line as `> ` rather than `>`.
const withoutTrailingSpaces = (markdown: string) =>
  markdown
    .split('\n')
    .map((line) => line.trimEnd())
    .join('\n')
    .trim()
const unquote = (markdown: string) => withoutTrailingSpaces(markdown.replace(/^> ?/gm, ''))
const unindented = (markdown: string) => markdown.replace(/^[> ]+/gm, '')

type QuoteEntry = { start: number; end: number; html: string }

// Use quote blocks only when they save the source (or older builds' list indent) or what the literal paragraph saves.
function quoteMarkup(
  probe: () => Element,
  quote: string[],
  structured: string,
  original: () => string | null
): string {
  const literalSource = trimQuoteText(quote.join('\n'))
  const literal = `<p>${renderInline(literalSource).replace(/\n/g, '<br />')}</p>`
  if (structured === literal || literalCorruptsCodeEntity(literalSource, literal, structured)) {
    return structured
  }
  const element = probe()
  element.innerHTML = structured
  const structuredMarkdown = blockMarkdown(element)
  const saved = unquote(structuredMarkdown)
  const source = withoutTrailingSpaces(quote.join('\n'))
  if (
    saved === source ||
    // Only an indent-only difference can be older builds' list indent, so skip that serialization otherwise.
    (unindented(saved) === unindented(source) && unquote(blockMarkdown(element, true)) === source)
  ) {
    return structured
  }
  element.innerHTML = literal
  const fallback = blockMarkdown(element)
  if (fallback === structuredMarkdown || literalCorruptsHeading(structured, fallback)) {
    return structured
  }
  // Normalization must not add visible markers to the literal fallback.
  const authored = original()
  return authored === null || authored === literalSource
    ? literal
    : `<p>${renderInline(authored).replace(/\n/g, '<br />')}</p>`
}

// A code block always keeps its <pre> markup (the literal paragraph turns fences into inline code),
// while contiguous non-<pre> runs around it still go through round-trip preservation.
function resolveQuoteBlocks(
  probe: () => Element,
  quote: string[],
  entries: QuoteEntry[],
  original: (start: number, end: number) => string | null
): string {
  const only = entries.length === 1 ? entries[0] : undefined
  // The child already checked its source; wrapping it again only adds one quote marker per line.
  if (only?.start === 0 && only.end === quote.length && only.html.startsWith('<blockquote>')) {
    return only.html
  }
  const resolved: string[] = []
  let runStart = -1
  let runEnd = -1
  let runHtml: string[] = []
  const flushRun = () => {
    if (runHtml.length === 0) {
      return
    }
    resolved.push(
      quoteMarkup(probe, quote.slice(runStart, runEnd), runHtml.join('\n'), () =>
        original(runStart, runEnd)
      )
    )
    runStart = -1
    runEnd = -1
    runHtml = []
  }
  for (const entry of entries) {
    if (entry.html.includes('<pre')) {
      flushRun()
      resolved.push(entry.html)
    } else {
      if (runStart === -1) {
        runStart = entry.start
      }
      runEnd = entry.end
      runHtml.push(entry.html)
    }
  }
  flushRun()
  return resolved.join('\n') || '<p><br /></p>'
}

function codeBlockHtml(language: string, code: string): string {
  return `<pre data-language="${escapeLiteralHtml(language)}"><code>${escapeLiteralHtml(code)}</code></pre>`
}

function readFencedCode(lines: string[], start: number): { html: string; end: number } | null {
  const fence = openingFence(lines[start] ?? '')
  if (!fence) {
    return null
  }
  const fenceIndent = new RegExp(`^ {0,${fence.indent}}`)
  const code: string[] = []
  let end = start + 1
  while (end < lines.length && !closesFence(lines[end] ?? '', fence.fence)) {
    code.push((lines[end] ?? '').replace(fenceIndent, ''))
    end += 1
  }
  // A final newline draws no line, so code ending in a blank line gets one more; saving drops it.
  const text = code.at(-1) === '' ? `${code.join('\n')}\n` : code.join('\n')
  // A fence that is never closed runs to the last line.
  return { html: codeBlockHtml(fence.language, text), end: Math.min(end + 1, lines.length) }
}

function readTable(
  lines: string[],
  start: number,
  closesComment: (row: number) => boolean
): { html: string; end: number } | null {
  const headerLine = lines[start] ?? ''
  const separatorLine = lines[start + 1]
  if (
    separatorLine === undefined ||
    isBlockStart(headerLine) ||
    !isTableSeparator(headerLine, separatorLine)
  ) {
    return null
  }
  const headers = splitTableRow(headerLine)
  const separators = splitTableRow(separatorLine)
  const rows: string[][] = []
  let end = start + 2
  while (end < lines.length && !endsTableBody(lines[end] ?? '') && !closesComment(end)) {
    rows.push(splitTableRow(lines[end] ?? ''))
    end += 1
  }
  const head = headers
    .map((cell, cellIndex) => {
      const align = separatorAlignment(separators[cellIndex] ?? '')
      return `<th${align ? ` align="${align}"` : ''}>${renderInline(cell, true)}</th>`
    })
    .join('')
  // Short rows pad to the header width; wider rows keep every cell so none of their text drops on save.
  const body = rows
    .map((row) => {
      const cells =
        row.length < headers.length ? headers.map((_, cellIndex) => row[cellIndex] ?? '') : row
      return `<tr>${cells.map((cell) => `<td>${renderInline(cell, true)}</td>`).join('')}</tr>`
    })
    .join('')
  return { html: `<table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`, end }
}

// Read fenced/table/list blocks by their own consumed line runs, not flat replacements; empty source still needs paragraph for placeholder.
// Inside a list item paragraphs read `<br>` tokens, the item writer's spelling of a typed line break.
export function markdownToHtml(scope: RichMarkdownEditorScope, markdown: MarkdownSource): string {
  const insideListItem = typeof markdown !== 'string'
  const { source, headingLengths, quoteEnds, lines: initial } = readBlockLines(markdown)
  let lines = initial
  let sourceOffset = 0
  // The note's final newline ends its last line; a list item's trailing blank line is content, as in CommonMark.
  if (!insideListItem && lines.length > 1 && lines.at(-1) === '') {
    lines.pop()
  }
  let html: string[] = []
  let quoteEntries: QuoteEntry[] | null = null
  let index = 0
  const parents: {
    lines: string[]
    html: string[]
    entries: QuoteEntry[] | null
    start: number
    index: number
    listContinues: boolean
  }[] = []
  // Indented blocks after a list belong to its items (read here as text), never to an indented code block.
  let listContinues = false
  // Every marker in a run read as text stays text, so later ones skip the scan.
  let emptyTextEnd = 0
  // The last line of top-level text that opens an HTML comment, or -1.
  let commentStart = -1
  // A `-->` in an ordinary table is just a cell, so it ends the table only while a comment is open.
  const closesComment = (row: number): boolean => {
    if (commentStart === -1 || parents.length || !lines[row]?.includes('-->')) {
      return false
    }
    const isOpen = !lines.slice(commentStart, row).some((line) => line.includes('-->'))
    commentStart = -1
    return isOpen
  }
  const pushBlock = (start: number, end: number, block: string) => {
    const markup =
      insideListItem && !parents.length ? markListBlock(block, lines, start, html.at(-1)) : block
    html.push(markup)
    quoteEntries?.push({ start, end, html: markup })
  }
  let quoteProbe: Element | null = null
  // Inert document so probed images and links never load.
  const probe = () =>
    (quoteProbe ??= scope
      .getDocument()
      .implementation.createHTMLDocument('')
      .createElement('blockquote'))
  while (index < lines.length || parents.length > 0) {
    if (index >= lines.length) {
      const parent = parents.pop()
      if (!parent) {
        break
      }
      const depth = parents.length + 1
      const markup = resolveQuoteBlocks(probe, lines, quoteEntries ?? [], (start, end) =>
        authoredQuoteSource(source, lines.slice(start, end), sourceOffset + start, depth)
      )
      lines = parent.lines
      html = parent.html
      quoteEntries = parent.entries
      index = parent.index
      listContinues = parent.listContinues
      sourceOffset -= parent.start
      pushBlock(parent.start, index, `<blockquote>${markup}</blockquote>`)
      continue
    }
    const line = lines[index] ?? ''
    if (!line.trim()) {
      index += 1
      continue
    }
    const blockStart = index
    // An item's continuation is indented at least two columns; anything less ends the list.
    if (!/^(?: {2}| ?\t)/.test(line)) {
      listContinues = false
    }
    const fenced = readFencedCode(lines, index)
    if (fenced) {
      index = fenced.end
      pushBlock(blockStart, index, fenced.html)
      continue
    }
    // Indented code can't interrupt a paragraph, a quote's included (its lazy continuation) unless it ended blank.
    const afterParagraph =
      /^<(?:p|blockquote)[ >]/.test(html.at(-1) ?? '') &&
      /[^ \t]/.test((lines[index - 1] ?? '').replace(/^ {0,3}>/, ''))
    const indentedCode = afterParagraph || listContinues ? null : readIndentedCode(lines, index)
    if (indentedCode) {
      index = indentedCode.end
      pushBlock(blockStart, index, codeBlockHtml('', indentedCode.code))
      continue
    }
    if (isThematicBreak(line)) {
      index += 1
      pushBlock(blockStart, index, '<hr />')
      continue
    }
    const table = readTable(lines, index, closesComment)
    if (table) {
      index = table.end
      pushBlock(blockStart, index, table.html)
      continue
    }
    const heading = readHeading(lines, index, headingLengths.get(sourceOffset + index))
    if (heading) {
      index = heading.end
      pushBlock(blockStart, index, heading.html)
      continue
    }
    if (/^ {0,3}>/.test(line)) {
      const quote: string[] = []
      while (index < lines.length && /^ {0,3}>/.test(lines[index] ?? '')) {
        quote.push((lines[index] ?? '').replace(/^ {0,3}>\s?/, ''))
        index += 1
      }
      parents.push({ lines, html, entries: quoteEntries, start: blockStart, index, listContinues })
      sourceOffset += blockStart
      listContinues = false
      lines = quote
      html = []
      quoteEntries = []
      index = 0
      continue
    }
    if (
      sourceOffset + index >= emptyTextEnd &&
      (/^\s*(?:[-*+]|\d+[.)])[^\S\r\n\u2028\u2029]+/.test(line) || opensWithEmptyItem(lines, index))
    ) {
      const list = parseListTree(lines, index, (row) => quoteEnds.has(sourceOffset + row))
      // Empty marker produces no list item and no index progress; fall through as text instead of continuing forever.
      if (list.nextIndex > index) {
        index = list.nextIndex
        listContinues = true
        pushBlock(
          blockStart,
          index,
          renderListItems(
            scope,
            list.items,
            (content) => markdownToHtml(scope, content),
            insideListItem || parents.length ? undefined : blockStart
          )
        )
        continue
      }
      emptyTextEnd = sourceOffset + emptyRunEnd(lines, index)
    }
    const paragraph: string[] = []
    while (
      index < lines.length &&
      (lines[index] ?? '').trim() &&
      !headingLengths.has(sourceOffset + index) &&
      !isBlockStart(lines[index] ?? '', paragraph.length > 0) &&
      !(index + 1 < lines.length && isTableSeparator(lines[index] ?? '', lines[index + 1] ?? ''))
    ) {
      if (!parents.length && /^ {0,3}<!--/.test(lines[index] ?? '')) {
        commentStart = index
      }
      paragraph.push(lines[index] ?? '')
      index += 1
    }
    if (paragraph.length === 0) {
      // Consume bare markers no reader accepts so the loop still advances.
      paragraph.push(lines[index] ?? '')
      index += 1
    }
    const text = paragraph.join('\n')
    pushBlock(
      blockStart,
      index,
      `<p>${insideListItem ? renderItemInline(text) : renderInline(text).replace(/\n/g, '<br />')}</p>`
    )
  }
  return html.join('\n') || '<p class="is-empty"><br /></p>'
}
