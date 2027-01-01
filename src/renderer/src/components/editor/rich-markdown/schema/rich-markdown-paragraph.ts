import type { JSONContent, MarkdownRendererHelpers } from '@tiptap/core'
import { Paragraph } from '@tiptap/extension-paragraph'
import { Fragment, type Node as ProseMirrorNode } from '@tiptap/pm/model'
import { encodeEdgeSpaces } from './rich-markdown-prose-entities'
import { RichMarkdownSoftBreak } from './rich-markdown-soft-break'

// Table cell paragraphs render inside pipes and cannot open block constructs on reparse.
const TABLE_PARENT_TYPES = new Set(['table', 'tableCell', 'tableHeader'])
// Their parsers trim every Unicode space around the content.
const TRIMMING_PARENT_TYPES = new Set([...TABLE_PARENT_TYPES, 'taskItem'])
// Four columns, which Markdown reads as a code block.
const CODE_INDENT = /^(?: {4}| {0,3}\t)[ \t]*/
const MAY_START_BLOCK = /^ {0,3}[-+#=\d|:]/m
const FIRST_LINE_BULLET = /^( {0,3})([-+])(?=[ \t]|$)/
const CONTINUATION_BULLET = /^( {0,3})([-+])(?=[ \t])/
const ATX_HEADING = /^( {0,3})(#{1,6})(?=\s|$)/
const FIRST_LINE_ORDERED = /^( {0,3}\d+)([.)])(?=\s|$)/
const CONTINUATION_ORDERED = /^( {0,3}0*1)([.)])(?=[ \t])/
const FIRST_LINE_THEMATIC_BREAK = /^( {0,3})((?:-[ \t]*){3,})$/
const CONTINUATION_UNDERLINE_OR_BREAK =
  /^( {0,3})((?:-[ \t]*){3,}|=+[ \t]*|(?:\|[ \t]*)?:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*(?:\|[ \t]*)?)$/

// Why: inside a list item any `N.` line opens a new item, not only `1.`, so `15. März` after a hard break became a step.
const LIST_PARENT_TYPES = new Set(['listItem', 'taskItem'])

function escapeBlockStartLine(line: string, first: boolean, inList: boolean): string {
  // Trailing spaces are kept inside capture groups so hard-break markers survive escaping.
  return line
    .replace(first ? FIRST_LINE_BULLET : CONTINUATION_BULLET, '$1\\$2')
    .replace(ATX_HEADING, '$1\\$2')
    .replace(first || inList ? FIRST_LINE_ORDERED : CONTINUATION_ORDERED, '$1\\$2')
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
  helpers: MarkdownRendererHelpers,
  inList: boolean
): string {
  if (!markdown.includes('\n')) {
    return escapeBlockStartLine(markdown, true, inList)
  }
  const lines = markdown.split('\n')
  const escapable = getEscapableLines(content, helpers, lines.length)
  return lines
    .map((line, index) =>
      escapable && !escapable[index] ? line : escapeBlockStartLine(line, index === 0, inList)
    )
    .join('\n')
}

export const RichMarkdownParagraph = Paragraph.extend({
  addExtensions: () => [RichMarkdownSoftBreak],
  parseMarkdown(token, helpers) {
    const tokens = token.tokens ?? []
    // Keep lone inline images inside paragraphs; use the same safe parser if an upstream upgrade removes its own.
    if (!Paragraph.config.parseMarkdown || (tokens.length === 1 && tokens[0]?.type === 'image')) {
      return helpers.createNode('paragraph', undefined, helpers.parseInline(tokens))
    }
    return Paragraph.config.parseMarkdown.call(this, token, helpers)
  },
  renderMarkdown(node, helpers, ctx) {
    const base = Paragraph.config.renderMarkdown
      ? Paragraph.config.renderMarkdown.call(this, node, helpers, ctx)
      : helpers.renderChildren(node.content ?? [])
    // Alone, no-break spaces would read back as an empty paragraph or document.
    const isBlankSpacing = base.includes('\u00a0') && base.trim() === ''
    const rendered =
      isBlankSpacing || TRIMMING_PARENT_TYPES.has(ctx?.parentType ?? '')
        ? encodeEdgeSpaces(base)
        : base
    if (
      !rendered ||
      TABLE_PARENT_TYPES.has(ctx?.parentType ?? '') ||
      !MAY_START_BLOCK.test(rendered)
    ) {
      return rendered
    }
    return escapeParagraphBlockStarts(
      rendered,
      node.content,
      helpers,
      LIST_PARENT_TYPES.has(ctx?.parentType ?? '')
    )
  }
})

/** Indentation that a file cannot hold: as wide as a code block's, or any between a list marker and its text. */
function unsavedIndent(index: number, parentType: string): RegExp {
  return index === 0 && LIST_PARENT_TYPES.has(parentType) ? /^[ \t]+/ : CODE_INDENT
}

/** For an editor that hides indentation. */
export const RichMarkdownUnindentedParagraph = RichMarkdownParagraph.extend({
  renderMarkdown(node, helpers, ctx) {
    const [first, ...rest] = node.content ?? []
    const text = first?.text?.replace(unsavedIndent(ctx?.index ?? 0, ctx?.parentType ?? ''), '')
    const content = text === first?.text ? node.content : [{ ...first, text }, ...rest]
    return RichMarkdownParagraph.config.renderMarkdown!.call(
      this,
      { ...node, content },
      helpers,
      ctx
    )
  }
})

function withoutUnsavedIndents(node: ProseMirrorNode, index = 0, parentType = ''): ProseMirrorNode {
  if (node.type.name === 'paragraph') {
    const indent = unsavedIndent(index, parentType).exec(node.firstChild?.text ?? '')
    return node.cut(indent?.[0].length ?? 0)
  }
  if (node.isTextblock) {
    return node
  }
  const children = node.children.map((child, i) => withoutUnsavedIndents(child, i, node.type.name))
  return node.copy(Fragment.from(children))
}

/** Whether nothing but the indentation that is not saved got lost. */
export function reopensAsShown(reopened: ProseMirrorNode, shown: ProseMirrorNode): boolean {
  return reopened.eq(shown) || reopened.eq(withoutUnsavedIndents(shown))
}
