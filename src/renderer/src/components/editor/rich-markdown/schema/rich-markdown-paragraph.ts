import type {
  JSONContent,
  MarkdownParseHelpers,
  MarkdownParseResult,
  MarkdownRendererHelpers,
  MarkdownToken
} from '@tiptap/core'
import { Paragraph } from '@tiptap/extension-paragraph'

type ParagraphMarkdownParser = (
  token: MarkdownToken,
  helpers: MarkdownParseHelpers
) => MarkdownParseResult

const baseParseMarkdown = Paragraph.config.parseMarkdown as ParagraphMarkdownParser | undefined
const baseRenderMarkdown =
  typeof Paragraph.config.renderMarkdown === 'function'
    ? Paragraph.config.renderMarkdown
    : undefined

// Table cell paragraphs render inside pipes and cannot open block constructs on reparse.
const TABLE_PARENT_TYPES = new Set(['table', 'tableCell', 'tableHeader'])
const MAY_START_BLOCK = /^ {0,3}[-+#=\d|:]/m
const FIRST_LINE_BULLET = /^( {0,3})([-+])(?=[ \t]|$)/
const CONTINUATION_BULLET = /^( {0,3})([-+])(?=[ \t])/
const ATX_HEADING = /^( {0,3})(#{1,6})(?=[ \t]|$)/
const FIRST_LINE_ORDERED = /^( {0,3}\d{1,9})([.)])(?=[ \t]|$)/
const CONTINUATION_ORDERED = /^( {0,3}0*1)([.)])(?=[ \t])/
const FIRST_LINE_THEMATIC_BREAK = /^( {0,3})((?:-[ \t]*){3,})$/
const CONTINUATION_UNDERLINE_OR_BREAK =
  /^( {0,3})((?:-[ \t]*){3,}|=+[ \t]*|(?:\|[ \t]*)?:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*(?:\|[ \t]*)?)$/

function escapeBlockStartLine(line: string, first: boolean): string {
  // Trailing spaces are kept inside capture groups so hard-break markers survive escaping.
  return line
    .replace(first ? FIRST_LINE_BULLET : CONTINUATION_BULLET, '$1\\$2')
    .replace(ATX_HEADING, '$1\\$2')
    .replace(first ? FIRST_LINE_ORDERED : CONTINUATION_ORDERED, '$1\\$2')
    .replace(first ? FIRST_LINE_THEMATIC_BREAK : CONTINUATION_UNDERLINE_OR_BREAK, '$1\\$2')
}

function countNewlines(text: string): number {
  let count = 0
  for (let index = text.indexOf('\n'); index !== -1; index = text.indexOf('\n', index + 1)) {
    count += 1
  }
  return count
}

function pushRepeated(target: boolean[], value: boolean, count: number): void {
  for (let index = 0; index < count; index += 1) {
    target.push(value)
  }
}

function getEscapableLines(
  content: JSONContent[] | undefined,
  helpers: MarkdownRendererHelpers,
  lineCount: number
): boolean[] | null {
  if (!Array.isArray(content) || content.length === 0) {
    return null
  }
  // Lines starting inside raw inline HTML, inline code, or multiline link titles are not prose block starts.
  const escapable = [true]
  let hasNonEscapable = false
  for (let index = 0; index < content.length; index += 1) {
    const child = content[index]
    if (child.type === 'hardBreak') {
      escapable.push(true)
      continue
    }
    if (child.type === 'text') {
      const isCode = child.marks?.some((mark) => mark.type === 'code') ?? false
      const newlines = countNewlines(child.text ?? '')
      if (newlines > 0) {
        pushRepeated(escapable, !isCode, newlines)
        if (isCode) {
          hasNonEscapable = true
        }
      }
      const nextMarks = content[index + 1]?.marks ?? []
      for (const mark of child.marks ?? []) {
        const title = mark.attrs?.title
        if (typeof title !== 'string' || !title.includes('\n')) {
          continue
        }
        const continues = nextMarks.some(
          (next) =>
            next.type === mark.type &&
            next.attrs?.href === mark.attrs?.href &&
            next.attrs?.title === title
        )
        if (!continues) {
          pushRepeated(escapable, false, countNewlines(title))
          hasNonEscapable = true
        }
      }
      continue
    }
    const renderedChild = helpers.renderChild?.(child, index) ?? helpers.renderChildren(child)
    const newlines = countNewlines(renderedChild)
    if (newlines > 0) {
      pushRepeated(escapable, false, newlines)
      hasNonEscapable = true
    }
  }
  return hasNonEscapable && escapable.length === lineCount ? escapable : null
}

function escapeParagraphBlockStarts(
  markdown: string,
  content: JSONContent[] | undefined,
  helpers: MarkdownRendererHelpers
): string {
  if (!markdown.includes('\n')) {
    return escapeBlockStartLine(markdown, true)
  }
  const lines = markdown.split('\n')
  const escapable = getEscapableLines(content, helpers, lines.length)
  return lines
    .map((line, index) =>
      escapable && !escapable[index] ? line : escapeBlockStartLine(line, index === 0)
    )
    .join('\n')
}

export const RichMarkdownParagraph = Paragraph.extend({
  parseMarkdown: (token, helpers) => {
    const tokens = token.tokens ?? []
    // Keep lone inline images inside paragraphs; use the same safe parser if an upstream upgrade removes baseParseMarkdown.
    if (!baseParseMarkdown || (tokens.length === 1 && tokens[0]?.type === 'image')) {
      return helpers.createNode('paragraph', undefined, helpers.parseInline(tokens))
    }
    return baseParseMarkdown(token, helpers)
  },
  renderMarkdown: (node, helpers, ctx) => {
    const rendered = baseRenderMarkdown
      ? baseRenderMarkdown(node, helpers, ctx)
      : helpers.renderChildren(node.content ?? [])
    if (
      !rendered ||
      TABLE_PARENT_TYPES.has(ctx?.parentType ?? '') ||
      !MAY_START_BLOCK.test(rendered)
    ) {
      return rendered
    }
    return escapeParagraphBlockStarts(rendered, node.content, helpers)
  }
})
