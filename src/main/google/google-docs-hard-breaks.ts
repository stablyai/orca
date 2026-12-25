import type { Nodes } from 'mdast'
import { yieldToEventLoop } from '../../shared/concurrency/event-loop-yield'
import { codeSpanEnds } from './google-docs-markdown-scan'

type HardBreak = 'spaces' | 'backslash'

type MarkdownParser = { parse(source: string): Nodes }
let parserLoader: Promise<MarkdownParser> | null = null

// Loaded on first use: PR refresh loads this chunk at boot.
function loadMarkdownParser(): Promise<MarkdownParser> {
  parserLoader ??= Promise.all([import('unified'), import('remark-parse')])
    .then(([{ unified }, { default: remarkParse }]) =>
      unified()
        // Only breaks are read, and pairing emphasis and link marks is quadratic.
        .data('micromarkExtensions', [
          { disable: { null: ['attention', 'labelStartLink', 'labelStartImage', 'labelEnd'] } }
        ])
        .use(remarkParse)
        .freeze()
    )
    .catch((error: unknown) => {
      parserLoader = null
      throw error
    })
  return parserLoader
}

const MARKER_AT_END = /\\$|\S {2,}$/
const FENCE = /^(?:\s*`{3,}[^`]*| {0,3}~{3,}.*)$/
const INDENTED = /^(?: {4}| {0,3}\t)/
const LIST_ITEM = /^(?:[-*+]|\d{1,9}[.)])[ \t]+\S/
const PARAGRAPH_ENDING_ITEM = /^(?:[-*+]|1[.)])[ \t]+\S/
const PLAIN_START = /^(?:\p{L}|\*\*\S)/u
const SPLIT_AFTER_CHARS = 1024
const YIELD_AFTER_MS = 8

/** The lines, by index, that end in a CommonMark hard break. */
export async function markdownHardBreaks(lines: string[]): Promise<Map<number, HardBreak>> {
  const breaks = new Map<number, HardBreak>()
  let start = 0
  let marked = false
  let size = 0
  let inList = false
  let spansLines = false
  let sliceStart = performance.now()
  const endBlock = async (end: number, nextStart = end + 1) => {
    if (marked) {
      const source = lines.slice(start, end).join('\n')
      const parser = await loadMarkdownParser()
      const collect = (node: Nodes): void => {
        const position = node.position?.start
        if (node.type === 'break' && position?.offset !== undefined) {
          const kind = source[position.offset] === '\\' ? 'backslash' : 'spaces'
          breaks.set(start + position.line - 1, kind)
        } else if ('children' in node) {
          node.children.forEach(collect)
        }
      }
      collect(parser.parse(source))
      if (performance.now() - sliceStart >= YIELD_AFTER_MS) {
        await yieldToEventLoop()
        sliceStart = performance.now()
      }
    }
    start = nextStart
    marked = false
    size = 0
    inList = false
    spansLines = false
  }
  // No paragraph crosses a blank line or fence, so only blocks with a marker are parsed. Indented
  // lines stay with the block above: they are a list item's paragraph or code depending on it.
  for (const [index, line] of lines.entries()) {
    const next = lines[index + 1] ?? ''
    if (FENCE.test(line) || (!line.trim() && next.trim() && !INDENTED.test(next))) {
      await endBlock(index)
      continue
    }
    marked ||= next.trim() !== '' && MARKER_AT_END.test(line)
    size += line.length
    inList ||= (index === start ? LIST_ITEM : PARAGRAPH_ENDING_ITEM).test(line)
    spansLines ||= !PLAIN_START.test(line) || /<|\\`/.test(line) || hasOpenCode(line)
    // These next lines keep their meaning alone: only a bullet or `1.` ends a paragraph outside a list.
    if (
      size >= SPLIT_AFTER_CHARS &&
      ((inList ? LIST_ITEM : PARAGRAPH_ENDING_ITEM).test(next) ||
        (!spansLines && PLAIN_START.test(next)))
    ) {
      // Both chunks parse the next line, so the break before it is still seen.
      await endBlock(index + 2, index + 1)
    }
  }
  await endBlock(lines.length)
  return breaks
}

function hasOpenCode(line: string): boolean {
  const ends = codeSpanEnds(line)
  let closedUntil = 0
  for (const { index } of line.matchAll(/`+/g)) {
    if (index >= closedUntil) {
      const end = ends.get(index)
      if (end === undefined) {
        return true
      }
      closedUntil = end
    }
  }
  return false
}
