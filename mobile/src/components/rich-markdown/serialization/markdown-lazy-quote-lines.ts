import MarkdownIt from 'markdown-it'
import { scanInlineCodeSpans } from './markdown-block-code-spans'
import {
  listLineText,
  SETEXT_UNDERLINE,
  trimQuoteText,
  type ListBlockLine
} from './markdown-list-parse'
import { isTableSeparator } from './markdown-table-rows'

const QUOTE_PREFIX = /^(?: {0,3}>[ \t]?)*/

const quotePrefix = (line: string) => line.match(QUOTE_PREFIX)?.[0] ?? ''
const quoteMarks = (prefix: string) => prefix.match(/>/g)?.length ?? 0

// Each unmarked run renders on its own, so backticks cannot pair across quote boundaries.
function codeContinuationLines(lines: string[], first: number): Set<number> | null {
  let last = first
  while (last < lines.length && !quotePrefix(lines[last]!)) {
    last += 1
  }
  if (last <= first + 1) {
    return null
  }
  const rows = new Set<number>()
  let row = first
  let offset = 0
  scanInlineCodeSpans(lines.slice(first, last).join('\n'), false, (start, end) => {
    while (offset < end) {
      if (offset > start) {
        rows.add(row)
      }
      offset += lines[row]!.length + 1
      row += 1
    }
  })
  return rows
}

function expandPrefixTabs(line: string): string {
  const run = line.match(/^[ >\t]*/)?.[0] ?? ''
  if (!run.includes('\t')) {
    return line
  }
  const prefix: string[] = []
  let column = 0
  for (const char of run) {
    const width = char === '\t' ? 4 - (column % 4) : 1
    prefix.push(char === '\t' ? ' '.repeat(width) : char)
    column += width
  }
  return prefix.join('') + line.slice(run.length)
}

function unquoteAuthoredLine(line: string, depth: number): string {
  const expanded = expandPrefixTabs(line)
  if (expanded === line) {
    for (let level = 0; level < depth; level += 1) {
      const next = line.replace(/^ {0,3}>\s?/, '')
      if (next === line) {
        break
      }
      line = next
    }
    return line
  }
  let end = 0
  for (let level = 0; level < depth; level += 1) {
    const marker = expanded.slice(end).match(/^ {0,3}> ?/)
    if (!marker) {
      break
    }
    end += marker[0].length
  }
  let column = 0
  let index = 0
  while (column < end) {
    column += line[index] === '\t' ? 4 - (column % 4) : 1
    index += 1
  }
  // Keep unconsumed tabs verbatim; only a partially consumed tab needs residual spaces.
  return ' '.repeat(column - end) + line.slice(index)
}

export function authoredQuoteSource(
  source: ReadonlyMap<number, string>,
  quote: readonly string[],
  start: number,
  depth: number
): string | null {
  let authored: string[] | null = null
  for (let index = 0; index < quote.length; index += 1) {
    const original = source.get(start + index)
    if (original !== undefined) {
      authored ??= [...quote]
      authored[index] = unquoteAuthoredLine(original, depth)
    }
  }
  return authored && trimQuoteText(authored.join('\n'))
}

const blockMarkdown = new MarkdownIt({ html: true }).disable([
  'inline',
  'linkify',
  'replacements',
  'smartquotes',
  'text_join'
])

export type MarkdownSource = string | ListBlockLine[]

/** Underlined headings among a quote's unmarked lines: the lines each one takes, by its first line. */
function unmarkedHeadings(paragraph: string[]): Map<number, number> {
  const lengths = new Map<number, number>()
  let codeLines: Set<number> | null = null
  let start = 0
  for (const [index, line] of paragraph.entries()) {
    if (quotePrefix(line)) {
      start = index + 1
      codeLines = codeContinuationLines(paragraph, start)
    } else if (index > start && !codeLines?.has(index) && SETEXT_UNDERLINE.test(line)) {
      lengths.set(start, index - start + 1)
      start = index + 1
    }
  }
  return lengths
}

/** Gives the quote paragraph at `first` the markers its lines lack, noting in `source` how they were written. */
function addMissingMarkers(
  lines: string[],
  paragraph: string[],
  first: number,
  quoteDepth: number,
  source: Map<number, string>
): void {
  for (const [row, line] of paragraph.entries()) {
    const index = first + row
    const prefix = quotePrefix(line)
    const text = line.slice(prefix.length)
    // The note reader lets tables end a quote; markdown-it includes them in its paragraph map.
    if (
      line.includes('|') &&
      isTableSeparator(text, expandPrefixTabs(lines[index + 1] ?? '').replace(QUOTE_PREFIX, ''))
    ) {
      return
    }
    const missing = quoteDepth - quoteMarks(prefix)
    if (missing > 0) {
      source.set(index, source.get(index) ?? lines[index] ?? '')
      lines[index] = prefix + '> '.repeat(missing) + text
    }
  }
}

// A paragraph or underlined heading may continue a quote without repeating the marker.
export function readBlockLines(raw: MarkdownSource): {
  lines: string[]
  headingLengths: ReadonlyMap<number, number>
  quoteEnds: ReadonlySet<number>
  /** The lines that were given quote markers, as they were written. */
  source: ReadonlyMap<number, string>
} {
  // A lazy list continuation may look like an underline. Ignore it for block boundaries only.
  const markdown =
    typeof raw === 'string'
      ? raw.replace(/\r\n?/g, '\n')
      : raw.map((line) => (typeof line === 'string' ? line : 'text')).join('\n')
  const lines = typeof raw === 'string' ? markdown.split('\n') : raw.map(listLineText)
  const source = new Map<number, string>()
  const headingLengths = new Map<number, number>()
  const quoteEnds = new Set<number>()
  if (!/^(?:[ \t]*>[^\n]*\n[ \t]*[^ \t\n]| {0,3}(?:=+|-+)[ \t]*$)/m.test(markdown)) {
    return { lines, headingLengths, quoteEnds, source }
  }
  let quoteDepth = 0
  let listDepth = 0
  for (const token of blockMarkdown.parse(markdown, {})) {
    const setext = token.type === 'heading_open' && (token.markup === '=' || token.markup === '-')
    // Items parse their own blocks after removing the marker's indentation.
    if (setext && !listDepth && token.map) {
      headingLengths.set(token.map[0], token.map[1] - token.map[0])
    }
    // Bare or closed quote blocks cannot absorb a following unindented paragraph.
    if (listDepth && token.type === 'blockquote_open' && token.map) {
      quoteEnds.add(token.map[1])
    }
    if (token.type === 'list_item_open') {
      listDepth += 1
    } else if (token.type === 'list_item_close') {
      listDepth -= 1
    } else if (token.type === 'blockquote_open' && listDepth === 0) {
      quoteDepth += 1
    } else if (token.type === 'blockquote_close' && listDepth === 0) {
      quoteDepth -= 1
    } else if ((token.type === 'paragraph_open' || setext) && quoteDepth > 0 && token.map) {
      const [first, end] = token.map
      const paragraph = lines.slice(first, end).map(expandPrefixTabs)
      if (
        // Do not invent a container the native reader cannot open from the authored first line.
        quoteMarks(quotePrefix(lines[first] ?? '')) < quoteDepth ||
        paragraph.every((line) => quoteMarks(quotePrefix(line)) >= quoteDepth)
      ) {
        continue
      }
      if (
        typeof raw === 'string' &&
        !setext &&
        paragraph.some((line) => /^[ \t]*(?:=+|-+)[ \t]*$/.test(line.replace(QUOTE_PREFIX, '')))
      ) {
        // Preserve the top-level quote boundary while list continuations stay in their quote.
        for (const [row, length] of unmarkedHeadings(paragraph)) {
          headingLengths.set(first + row, length)
        }
      } else {
        addMissingMarkers(lines, paragraph, first, quoteDepth, source)
      }
    }
  }
  return { lines, headingLengths, quoteEnds, source }
}
