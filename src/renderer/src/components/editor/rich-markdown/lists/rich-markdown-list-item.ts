import {
  renderNestedMarkdownContent,
  type JSONContent,
  type MarkdownRendererHelpers
} from '@tiptap/core'
import { ListItem } from '@tiptap/extension-list'
import { encodeEdgeSpaces } from '../schema/rich-markdown-prose-entities'

const DASH_ONLY_FIRST_LINE = /^-[- ]*(?:\n|$)/
const NUMBER_READ_AS_TEXT = /^(?!1[.)] *\S)\d+[.)] /

const isWrappedHtml = (child: JSONContent): boolean =>
  child.type === 'rawMarkdownHtmlInline' && String(child.attrs?.value).includes('\n')

const TAKES_LINE_BELOW = ['blockquote', 'bulletList', 'orderedList', 'taskList']

/** Directly under text, `- ` or `---` makes a heading, and only a list starting `1. x` is read as a list. */
export function separateFromText(
  markdown: string,
  child: JSONContent,
  previous?: JSONContent
): string {
  // A list or quote takes in an HTML line directly under it, or one indented to its text.
  if (child.type === 'rawMarkdownHtmlBlock' && TAKES_LINE_BELOW.includes(previous?.type ?? '')) {
    return `\n${markdown.trimStart()}`
  }
  const followsText = previous?.type === 'paragraph' && previous.content?.length
  const numberReadAsText =
    (followsText || previous?.type === 'blockquote') && NUMBER_READ_AS_TEXT.test(markdown)
  return numberReadAsText || (followsText && DASH_ONLY_FIRST_LINE.test(markdown))
    ? `\n${markdown}`
    : markdown
}

/** Nested lines align under the number or bullet, not under a checkbox. */
export function renderListItem(
  node: JSONContent,
  helpers: MarkdownRendererHelpers,
  { marker, isOrdered, checkbox = '' }: { marker: string; isOrdered: boolean; checkbox?: string }
): string {
  // Tiptap's ordered list parser trims every Unicode space; bullets keep them.
  const encodeEdges = (markdown: string): string =>
    isOrdered ? encodeEdgeSpaces(markdown) : markdown
  return renderNestedMarkdownContent(
    node,
    {
      ...helpers,
      indent: (line) => ' '.repeat(marker.length) + line,
      renderChildren: (children) => encodeEdges(helpers.renderChildren(children)),
      renderChild: (child, index) => {
        const previous = node.content?.[index - 1]
        const markdown = separateFromText(
          encodeEdges(helpers.renderChild?.(child, index) ?? helpers.renderChildren([child])),
          child,
          previous
        )
        // A table starts with a blank line, which ends an item that has no text yet. A checkbox
        // counts as text, and without the blank line it takes in the table.
        const endsItem =
          !checkbox && index === 1 && child.type === 'table' && !previous?.content?.length
        return endsItem ? markdown.trimStart() : markdown
      }
    },
    `${marker}${checkbox}`,
    undefined,
    // Raw HTML holds its own indentation, so more of it would grow with every save.
    { indentMainContent: !node.content?.[0]?.content?.some(isWrappedHtml) }
  )
}

export const RichMarkdownListItem = ListItem.extend({
  parseMarkdown(token, helpers) {
    const first = token.tokens?.[0]?.type
    let tokens = token.tokens
    const opening = tokens?.[first === 'space' ? 1 : 0]
    if (opening?.type === 'heading') {
      // Tiptap turns an item's opening heading into plain text, except behind a blank line.
      tokens = first === 'space' ? tokens : [{ type: 'space', raw: '' }, ...(tokens ?? [])]
      return ListItem.config.parseMarkdown?.call(this, { ...token, tokens }, helpers) ?? []
    }
    if (first === 'space') {
      tokens = tokens?.slice(1)
    } else if (first !== 'text' && first !== 'paragraph') {
      return ListItem.config.parseMarkdown?.call(this, token, helpers) ?? []
    }
    // A tight list uses text tokens for prose after a block. Tiptap only wraps the first one.
    if (tokens && tokens.length > 1 && tokens.some((child) => child.type === 'text')) {
      tokens = tokens.map((child) =>
        child.type === 'text' ? { ...child, type: 'paragraph' } : child
      )
    }
    if (tokens === token.tokens) {
      return ListItem.config.parseMarkdown?.call(this, token, helpers) ?? []
    }
    const parsed = ListItem.config.parseMarkdown?.call(this, { ...token, tokens }, helpers) ?? []
    if (Array.isArray(parsed) || !('type' in parsed) || parsed.content?.[0]?.type === 'paragraph') {
      return parsed
    }
    // A blank first line followed by a block child is an empty item holding that block.
    return { ...parsed, content: [{ type: 'paragraph', content: [] }, ...(parsed.content ?? [])] }
  },
  renderMarkdown(node, helpers, context) {
    const isOrdered = context?.parentType === 'orderedList'
    const start = context?.meta?.parentAttrs?.start
    const marker = isOrdered ? `${(Number.isInteger(start) ? start : 1) + context.index}. ` : '- '
    return renderListItem(node, helpers, { marker, isOrdered })
  }
})
