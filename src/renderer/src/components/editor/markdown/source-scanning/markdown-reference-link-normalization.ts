import {
  createMarkdownFenceTracker,
  findMarkdownLineEnd,
  skipMarkdownLineBreak
} from '#shared/markdown/markdown-fence-scanner'

// Unrolled label loop: an alternation overflows the regex stack on multi-megabyte lines.
const REFERENCE_DEFINITION_PATTERN =
  /^ {0,3}\[((?!\])[^[\]\\]*(?:\\.[^[\]\\]*)*)\]:[ \t]*(<[^>\n]+>|[^\s]+)(?:[ \t]+(?:"([^"]*)"|'([^']*)'|\(([^)]*)\)))?[ \t]*$/

export function hasMarkdownReferenceDefinitionLines(content: string): boolean {
  if (!content.includes(']:')) {
    return false
  }
  const fence = createMarkdownFenceTracker()
  let lineStart = 0
  for (;;) {
    const lineEnd = findMarkdownLineEnd(content, lineStart)
    const isFenceLine = fence.consumeRange(content, lineStart, lineEnd)
    if (
      !isFenceLine &&
      !fence.insideFence &&
      REFERENCE_DEFINITION_PATTERN.test(content.slice(lineStart, lineEnd))
    ) {
      return true
    }
    if (lineEnd >= content.length) {
      return false
    }
    lineStart = skipMarkdownLineBreak(content, lineEnd)
  }
}
