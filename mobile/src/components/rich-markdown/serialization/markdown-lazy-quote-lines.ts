import MarkdownIt from 'markdown-it'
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

/** Reads a note's blocks as CommonMark does; inline text stays unparsed. */
export const noteBlocks = new MarkdownIt({ html: true }).disable([
  'inline',
  'linkify',
  'replacements',
  'smartquotes',
  'text_join'
])

// Make only paragraph continuations explicit; fences, HTML and reference definitions cannot be lazy.
export function explicitQuoteLines(markdown: string): {
  lines: string[]
  source: ReadonlyMap<number, string> | null
} {
  const lines = markdown.split('\n')
  let source: Map<number, string> | null = null
  if (!/^ {0,3}>/m.test(markdown)) {
    return { lines, source: null }
  }
  let quoteDepth = 0
  let listDepth = 0
  for (const token of noteBlocks.parse(markdown, {})) {
    if (token.type === 'list_item_open') {
      listDepth += 1
    } else if (token.type === 'list_item_close') {
      listDepth -= 1
    } else if (token.type === 'blockquote_open' && listDepth === 0) {
      quoteDepth += 1
    } else if (token.type === 'blockquote_close' && listDepth === 0) {
      quoteDepth -= 1
    } else if (token.type === 'paragraph_open' && quoteDepth > 0 && token.map) {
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
        ) ||
        paragraph.some((line) => /^[ \t]*(?:=+|-+)[ \t]*$/.test(line.replace(QUOTE_PREFIX, '')))
      ) {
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
  return { lines, source }
}
