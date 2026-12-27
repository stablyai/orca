import {
  BLANK_LINE,
  HEADING_OR_BREAK_LINE,
  HTML_BLOCK_TAG,
  INDENTED_CODE
} from '#shared/markdown/markdown-code-span-scanner'
import {
  createMarkdownFenceTracker,
  getMarkdownFenceRanges
} from '#shared/markdown/markdown-fence-scanner'
import { createMarkdownIndentedCodeCursor } from '#shared/markdown/markdown-indented-code-cursor'

const CONTAINER_PREFIX = /^(?:[ \t]*(?:>|(?:[*+-]|\d{1,9}[.)])(?=[ \t]|$)))+[ \t]?/
const FENCE_OR_SETEXT_LINE = /^[ \t]*(?:`{3}|~{3}|(?:=+|-+)[ \t]*$)/
// Text, or one quote or list marker and text, which cannot be read as any other block.
const PLAIN_TEXT_LINE = /^(?:(?:>|[*+-]|\d{1,9}[.)]) )?["'(\p{L}]/u
// The editor's task tokenizer ends an item before an unindented line.
const TASK_ITEM = /^\s*[-+*] +\[[ xX]\] /
const HTML_TAG = `(?:${HTML_BLOCK_TAG}|pre|script|style|textarea)`
const LONE_TAG = '</?[a-z][a-z\\d-]*(?:\\s[^<>]*)?/?>[ \\t]*$'
const MATH_OR_HTML_EDGE = new RegExp(
  `^[ \\t]*(?:\\$\\$|<!--|</?${HTML_TAG}(?:[ \\t/>]|$)|${LONE_TAG})|(?:\\$\\$|-->|</${HTML_TAG}>)[ \\t]*$`,
  'i'
)

export type MarkdownOpenParagraphReader = {
  /** Reads the next line outside top-level fences; `lineStart` must ascend. */
  read: (line: string, lineStart: number) => void
  /** Whether a definition-shaped line here is text; when unsure this says no. */
  readsAsText: (line: string) => boolean
  /** Whether every line since the last blank one is plain text, so the open paragraph is certain. */
  isPlainText: () => boolean
}

export function createMarkdownOpenParagraphReader(content: string): MarkdownOpenParagraphReader {
  const isIndentedCode = createMarkdownIndentedCodeCursor(content, getMarkdownFenceRanges(content))
  let isOpen = false
  let isAfterBlank = true
  let isPlainText = true
  let isInQuote = false
  let isInTask = false
  let containerFence = createMarkdownFenceTracker()
  return {
    read: (line, lineStart) => {
      const prefix = CONTAINER_PREFIX.exec(line)?.[0] ?? ''
      const text = line.slice(prefix.length)
      if (!prefix && /^[^ \t]/.test(line)) {
        containerFence = createMarkdownFenceTracker()
      } else if (prefix || containerFence.insideFence) {
        containerFence.consume(text)
      }
      isInQuote = prefix.includes('>')
      const isCodeAfterBlock = !isOpen && !isAfterBlank && INDENTED_CODE.test(line)
      isAfterBlank = BLANK_LINE.test(line)
      isPlainText = isAfterBlank || (isPlainText && PLAIN_TEXT_LINE.test(line))
      isInTask = TASK_ITEM.test(line) || (isInTask && (isAfterBlank || /^[ \t]/.test(line)))
      isOpen = !(
        BLANK_LINE.test(text) ||
        isCodeAfterBlock ||
        HEADING_OR_BREAK_LINE.test(text) ||
        FENCE_OR_SETEXT_LINE.test(text) ||
        isInTask ||
        MATH_OR_HTML_EDGE.test(text) ||
        isIndentedCode(lineStart)
      )
    },
    readsAsText: (line) =>
      isOpen && !(containerFence.insideFence && (isInQuote || /^[^ \t]/.test(line))),
    isPlainText: () => isPlainText
  }
}
