import { Lexer, type Token, type Tokens } from 'marked'
import { forEachMarkdownLine } from '../../../../../../shared/markdown/markdown-fence-scanner'

const NESTED_FENCE = /^(?![~`])[ \t>]*(?:(?:[*+-]|\d{1,9}[.)])[ \t]+)?(?:`{3}|~{3})/m
type CodeRange = [number, number]

// Lists and quotes strip different prefixes from each line, but preserve the line numbers.
function collectCodeLines(
  source: string,
  tokens: Token[],
  first: number,
  ranges: CodeRange[]
): boolean {
  let line = first
  let cursor = 0
  for (const token of tokens) {
    const raw = token.raw
    if (!raw || !source.startsWith(raw, cursor)) {
      return false
    }
    cursor += raw.length
    const start = line
    for (let i = raw.indexOf('\n'); i !== -1; i = raw.indexOf('\n', i + 1)) {
      line++
    }
    if (token.type === 'code') {
      // A single indented HTML line can be the editor's own serialization of a raw block.
      if (token.codeBlockStyle !== 'indented' || token.text.includes('\n')) {
        ranges.push([start, line + Number(!raw.endsWith('\n'))])
      }
    } else if (token.type === 'list') {
      // Tiptap always parses an ordered item's first line as a paragraph.
      if (token.ordered) {
        continue
      }
      const items: Tokens.ListItem[] = token.items
      if (!items || !collectCodeLines(raw, items, start, ranges)) {
        return false
      }
    } else if (token.type === 'blockquote' || token.type === 'list_item') {
      // Marked adds checkbox tokens outside item.text. Tiptap tokenizes tasks separately.
      if (token.type === 'list_item' && token.task) {
        continue
      }
      if (!token.tokens || !collectCodeLines(token.text, token.tokens, start, ranges)) {
        return false
      }
    }
  }
  return !source.slice(cursor).trim()
}

export function createNestedCodeEndCursor(source: string): (index: number) => number {
  const outside = () => -1
  if (!NESTED_FENCE.test(source) && !/^(?:    |\t)[ \t]*</m.test(source)) {
    return outside
  }
  const normalized = source.replace(/\r\n?/g, '\n')
  const ranges: CodeRange[] = []
  try {
    // The editor can register extensions between initial load and later saves.
    const tokens = new Lexer().blockTokens(normalized)
    if (!collectCodeLines(normalized, tokens, 0, ranges) || !ranges.length) {
      return outside
    }
  } catch {
    return outside
  }
  const lines: number[] = []
  forEachMarkdownLine(source, (start) => lines.push(start))
  let next = 0
  return (index) => {
    while (next < ranges.length) {
      const [start, end] = ranges[next]
      if (index < lines[start]) {
        return -1
      }
      const limit = lines[end] ?? source.length
      if (index < limit) {
        return limit
      }
      next++
    }
    return -1
  }
}
