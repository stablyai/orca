// Synchronous mobile code-block finder using the same markdown-it block rules that draw messages.
import MarkdownIt from 'markdown-it'

const LINE_BREAK = /\r\n|\r|\n/g
// Blockquote/list markers that can open a line before an indented code block (never >=4-space indent).
const INDENTED_CONTAINER_PREFIX = /^(?: {0,3}(?:> ?|(?:[-*+]|\d{1,9}[.)])[ \t]))+/

let parser: MarkdownIt | undefined

function getCodeBlockParser(): MarkdownIt {
  if (!parser) {
    const md = new MarkdownIt({ html: true, linkify: false, typographer: false })
    md.core.ruler.disable(['inline', 'linkify', 'replacements', 'smartquotes'])
    md.block.ruler.disable(['table'])
    parser = md
  }
  return parser
}

function buildLineOffsets(text: string): { starts: number[]; ends: number[] } {
  const starts: number[] = []
  const ends: number[] = []
  let pos = 0
  LINE_BREAK.lastIndex = 0
  for (let match = LINE_BREAK.exec(text); match; match = LINE_BREAK.exec(text)) {
    starts.push(pos)
    ends.push(match.index)
    pos = match.index + match[0].length
  }
  starts.push(pos)
  ends.push(text.length)
  return { starts, ends }
}

/** Finds CommonMark code blocks (fenced and indented) in `source` synchronously as UTF-16
 *  `[start, end, fenced]` ranges, preserving container prefixes on the opening line and BOM. */
export function findMobileMarkdownCodeBlocks(
  source: string
): [start: number, end: number, fenced: boolean][] {
  const bom = Number(source.startsWith('\uFEFF'))
  const text = bom ? source.slice(1) : source
  const tokens = getCodeBlockParser().parse(text, {})
  const ranges: [number, number, boolean][] = []
  let lines: { starts: number[]; ends: number[] } | undefined
  for (const token of tokens) {
    if ((token.type === 'fence' || token.type === 'code_block') && token.map) {
      const [startLine, endLine] = token.map
      if (endLine <= startLine) {
        continue
      }
      lines ??= buildLineOffsets(text)
      const lastLine = Math.min(endLine, lines.ends.length) - 1
      if (startLine < lines.starts.length && lastLine >= startLine) {
        const lineStart = lines.starts[startLine]
        const lineText = text.slice(lineStart, lines.ends[startLine])
        const fenced = token.type === 'fence'
        const col = fenced
          ? Math.max(0, token.markup ? lineText.indexOf(token.markup) : 0)
          : (INDENTED_CONTAINER_PREFIX.exec(lineText)?.[0].length ?? 0)
        const start = bom + lineStart + col
        const end = bom + lines.ends[lastLine]
        if (end > start) {
          ranges.push([start, end, fenced])
        }
      }
    }
  }
  return ranges
}
