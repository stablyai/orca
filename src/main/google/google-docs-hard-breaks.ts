import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { visitParents } from 'unist-util-visit-parents'
import { yieldToEventLoop } from '../../shared/concurrency/event-loop-yield'

type HardBreak = 'spaces' | 'backslash'

const markdownParser = unified().use(remarkParse).freeze()
const MARKER_AT_END = /\\$|\S {2,}$/
const FENCE = /^(?:\s*`{3,}[^`]*| {0,3}~{3,}.*)$/
const INDENTED = /^(?: {4}| {0,3}\t)/
const YIELD_AFTER_MS = 8

/** The lines, by index, that end in a CommonMark hard break. */
export async function markdownHardBreaks(lines: string[]): Promise<Map<number, HardBreak>> {
  const breaks = new Map<number, HardBreak>()
  let start = 0
  let marked = false
  let sliceStart = performance.now()
  const endBlock = async (end: number) => {
    if (marked) {
      const source = lines.slice(start, end).join('\n')
      visitParents(markdownParser.parse(source), 'break', (node) => {
        const position = node.position?.start
        if (position?.offset !== undefined) {
          const kind = source[position.offset] === '\\' ? 'backslash' : 'spaces'
          breaks.set(start + position.line - 1, kind)
        }
      })
      if (performance.now() - sliceStart >= YIELD_AFTER_MS) {
        await yieldToEventLoop()
        sliceStart = performance.now()
      }
    }
    start = end + 1
    marked = false
  }
  // No paragraph crosses a blank line or fence, so only blocks with a marker are parsed. Indented
  // lines stay with the block above: they are a list item's paragraph or code depending on it.
  for (const [index, line] of lines.entries()) {
    const next = lines[index + 1] ?? ''
    if (FENCE.test(line) || (!line.trim() && next.trim() && !INDENTED.test(next))) {
      await endBlock(index)
    } else if (next.trim() && MARKER_AT_END.test(line)) {
      marked = true
    }
  }
  await endBlock(lines.length)
  return breaks
}
