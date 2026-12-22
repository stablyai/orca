import MarkdownIt from 'markdown-it'
import { listLineText, SETEXT_UNDERLINE, type ListBlockLine } from './markdown-list-parse'
import { isTableSeparator } from './markdown-table-rows'

const QUOTE_PREFIX = /^(?: {0,3}>[ \t]?)*/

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
  return authored?.join('\n').trim() ?? null
}

const blockMarkdown = new MarkdownIt({ html: true }).disable([
  'inline',
  'linkify',
  'replacements',
  'smartquotes',
  'text_join'
])

export type MarkdownSource = string | ListBlockLine[]

// A paragraph or underlined heading may continue a quote without repeating the marker.
export function readBlockLines(raw: MarkdownSource): {
  lines: string[]
  headingLengths: ReadonlyMap<number, number>
  quoteEnds: ReadonlySet<number>
  source: ReadonlyMap<number, string> | null
} {
  // A lazy list continuation may look like an underline. Ignore it for block boundaries only.
  const markdown =
    typeof raw === 'string'
      ? raw.replace(/\r\n?/g, '\n')
      : raw.map((line) => (typeof line === 'string' ? line : 'text')).join('\n')
  const lines = typeof raw === 'string' ? markdown.split('\n') : raw.map(listLineText)
  let source: Map<number, string> | null = null
  const headingLengths = new Map<number, number>()
  const quoteEnds = new Set<number>()
  if (!/^(?:[ \t]*>| {0,3}(?:=+|-+)[ \t]*$)/m.test(markdown)) {
    return { lines, headingLengths, quoteEnds, source: null }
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
      const paragraph = lines.slice(token.map[0], token.map[1])
      for (let index = 0; index < paragraph.length; index += 1) {
        paragraph[index] = expandPrefixTabs(paragraph[index] ?? '')
      }
      if (
        // Do not invent a container the native reader cannot open from the authored first line.
        ((lines[token.map[0]] ?? '').match(QUOTE_PREFIX)?.[0].match(/>/g)?.length ?? 0) <
          quoteDepth ||
        paragraph.every(
          (line) => (line.match(QUOTE_PREFIX)?.[0].match(/>/g)?.length ?? 0) >= quoteDepth
        )
      ) {
        continue
      }
      if (
        typeof raw === 'string' &&
        !setext &&
        paragraph.some((line) => /^[ \t]*(?:=+|-+)[ \t]*$/.test(line.replace(QUOTE_PREFIX, '')))
      ) {
        // Preserve the top-level quote boundary while list continuations stay in their quote.
        let start = 0
        for (const [index, line] of paragraph.entries()) {
          if (line.match(QUOTE_PREFIX)?.[0]) {
            start = index + 1
          } else if (index > start && SETEXT_UNDERLINE.test(line)) {
            headingLengths.set(token.map[0] + start, index - start + 1)
            start = index + 1
          }
        }
        continue
      }
      for (let index = token.map[0]; index < token.map[1]; index += 1) {
        const line = paragraph[index - token.map[0]] ?? ''
        const prefix = line.match(QUOTE_PREFIX)?.[0] ?? ''
        // The note reader lets tables end a quote; markdown-it includes them in its paragraph map.
        if (
          line.includes('|') &&
          isTableSeparator(
            line.slice(prefix.length),
            expandPrefixTabs(lines[index + 1] ?? '').replace(QUOTE_PREFIX, '')
          )
        ) {
          break
        }
        const missing = quoteDepth - (prefix.match(/>/g)?.length ?? 0)
        if (missing > 0) {
          source ??= new Map()
          source.set(index, source.get(index) ?? lines[index] ?? '')
          lines[index] = prefix + '> '.repeat(missing) + line.slice(prefix.length)
        }
      }
    }
  }
  return { lines, headingLengths, quoteEnds, source }
}
