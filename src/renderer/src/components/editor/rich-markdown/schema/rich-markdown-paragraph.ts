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
const ATX_HEADING = /^( {0,3})(#{1,6})(?=\s|$)/
const FIRST_LINE_ORDERED = /^( {0,3}\d+)([.)])(?=\s|$)/
const CONTINUATION_ORDERED = /^( {0,3}0*1)([.)])(?=[ \t])/
const FIRST_LINE_THEMATIC_BREAK = /^( {0,3})((?:-[ \t]*){3,})$/
const CONTINUATION_UNDERLINE_OR_BREAK =
  /^( {0,3})((?:-[ \t]*){3,}|=+[ \t]*|(?:\|[ \t]*)?:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*(?:\|[ \t]*)?)$/

// A line of only no-break spaces is spacing the author wrote, not the empty paragraph Tiptap reads it as.
export const ONLY_NO_BREAK_SPACES = /^\u00a0+$/

export function getSpacingParagraphText(node: JSONContent): string | undefined {
  const child =
    node.type === 'paragraph' && node.content?.length === 1 ? node.content[0] : undefined
  return child?.text && ONLY_NO_BREAK_SPACES.test(child.text) && !child.marks?.length
    ? child.text
    : undefined
}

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

function isProseChild(child: JSONContent): boolean {
  return child.type === 'text' || child.type === 'hardBreak'
}

function getEscapableLines(
  content: JSONContent[] | undefined,
  helpers: MarkdownRendererHelpers,
  lineCount: number
): boolean[] | null {
  if (!Array.isArray(content) || content.every(isProseChild)) {
    return null
  }
  // Lines starting inside raw inline nodes (such as multiline raw HTML) are not prose block starts.
  const escapable = [true]
  let hasNonEscapable = false
  let index = 0
  while (index < content.length) {
    if (isProseChild(content[index])) {
      const start = index
      while (index < content.length && isProseChild(content[index])) {
        index += 1
      }
      // Render prose runs through helpers so mark-emitted newlines (such as multiline link titles) stay aligned.
      pushRepeated(
        escapable,
        true,
        countNewlines(helpers.renderChildren(content.slice(start, index)))
      )
      continue
    }
    const child = content[index]
    const renderedChild = helpers.renderChild?.(child, index) ?? helpers.renderChildren(child)
    const newlines = countNewlines(renderedChild)
    if (newlines > 0) {
      pushRepeated(escapable, false, newlines)
      hasNonEscapable = true
    }
    index += 1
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
    if (
      tokens.length === 1 &&
      tokens[0].type === 'text' &&
      ONLY_NO_BREAK_SPACES.test(tokens[0].text ?? '')
    ) {
      return helpers.createNode('paragraph', undefined, helpers.parseInline(tokens))
    }
    // Keep lone inline images inside paragraphs; use the same safe parser if an upstream upgrade removes baseParseMarkdown.
    if (!baseParseMarkdown || (tokens.length === 1 && tokens[0]?.type === 'image')) {
      return helpers.createNode('paragraph', undefined, helpers.parseInline(tokens))
    }
    return baseParseMarkdown(token, helpers)
  },
  renderMarkdown: (node, helpers, ctx) => {
    const spacing = getSpacingParagraphText(node)
    if (spacing) {
      return '&nbsp;'.repeat(spacing.length)
    }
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
