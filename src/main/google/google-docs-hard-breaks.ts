import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { visitParents } from 'unist-util-visit-parents'

type HardBreak = 'spaces' | 'backslash'

const markdownParser = unified().use(remarkParse).freeze()
const MARKER_AT_END = /\\$|\S {2,}$/
const FENCE = /^(?:\s*`{3,}[^`]*| {0,3}~{3,}.*)$/
const INDENTED = /^(?: {4}| {0,3}\t)/

/** The lines, by index, that end in a CommonMark hard break. */
export function markdownHardBreaks(lines: string[]): Map<number, HardBreak> {
  const breaks = new Map<number, HardBreak>()
  let start = 0
  let marked = false
  const endBlock = (end: number) => {
    if (marked) {
      const source = lines.slice(start, end).join('\n')
      visitParents(markdownParser.parse(source), 'break', (node) => {
        const position = node.position?.start
        if (position?.offset !== undefined) {
          const kind = source[position.offset] === '\\' ? 'backslash' : 'spaces'
          breaks.set(start + position.line - 1, kind)
        }
      })
    }
    start = end + 1
    marked = false
  }
  // No paragraph crosses a blank line or fence, so only blocks with a marker are parsed. Indented
  // lines stay with the block above: they are a list item's paragraph or code depending on it.
  for (const [index, line] of lines.entries()) {
    const next = lines[index + 1] ?? ''
    if (FENCE.test(line) || (!line.trim() && next.trim() && !INDENTED.test(next))) {
      endBlock(index)
    } else if (next.trim() && MARKER_AT_END.test(line)) {
      marked = true
    }
  }
  endBlock(lines.length)
  return breaks
}
