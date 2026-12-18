import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { visitParents } from 'unist-util-visit-parents'

const markdownParser = unified().use(remarkParse).freeze()

export function markdownHardBreaks(source: string): Map<number, 'spaces' | 'backslash'> {
  const breaks = new Map<number, 'spaces' | 'backslash'>()
  if (!source.includes('\\') && !source.includes('  ')) {
    return breaks
  }
  // Only CommonMark paragraph continuations can consume a hard-break marker.
  visitParents(markdownParser.parse(source), 'break', (node) => {
    const start = node.position?.start
    if (start?.offset !== undefined) {
      breaks.set(start.line, source[start.offset] === '\\' ? 'backslash' : 'spaces')
    }
  })
  return breaks
}
