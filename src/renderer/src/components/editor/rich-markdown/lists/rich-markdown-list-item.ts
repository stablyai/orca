import { ListItem } from '@tiptap/extension-list'
import { encodeEdgeSpaces } from '../schema/rich-markdown-prose-entities'

const baseParseMarkdown = ListItem.config.parseMarkdown
const baseRenderMarkdown = ListItem.config.renderMarkdown

const DASH_ONLY_FIRST_LINE = /^-[- ]*(?:\n|$)/

export const RichMarkdownListItem = ListItem.extend({
  parseMarkdown: (token, helpers) => {
    const first = token.tokens?.[0]?.type
    let tokens = token.tokens
    if (first === 'space') {
      tokens = tokens?.slice(1)
    } else if (first !== 'text' && first !== 'paragraph') {
      return baseParseMarkdown?.(token, helpers) ?? []
    }
    // A tight list uses text tokens for prose after a block. Tiptap only wraps the first one.
    if (tokens && tokens.length > 1 && tokens.some((child) => child.type === 'text')) {
      tokens = tokens.map((child) =>
        child.type === 'text' ? { ...child, type: 'paragraph' } : child
      )
    }
    if (tokens === token.tokens) {
      return baseParseMarkdown?.(token, helpers) ?? []
    }
    const parsed = baseParseMarkdown?.({ ...token, tokens }, helpers) ?? []
    if (Array.isArray(parsed) || !('type' in parsed) || parsed.content?.[0]?.type === 'paragraph') {
      return parsed
    }
    // A blank first line followed by a block child is an empty item holding that block.
    return { ...parsed, content: [{ type: 'paragraph', content: [] }, ...(parsed.content ?? [])] }
  },
  renderMarkdown: (node, helpers, context) => {
    const { renderChild } = helpers
    if (!baseRenderMarkdown || !renderChild) {
      return baseRenderMarkdown?.(node, helpers, context) ?? ''
    }
    // Tiptap's ordered list parser trims every Unicode space; bullets keep them.
    const encodeEdges = (markdown: string): string =>
      context?.parentType === 'orderedList' ? encodeEdgeSpaces(markdown) : markdown
    const renderChildren: typeof helpers.renderChildren = (nodes, separator) =>
      encodeEdges(helpers.renderChildren(nodes, separator))
    const renderItemChild: typeof renderChild = (child, index) => {
      const markdown = encodeEdges(renderChild(child, index))
      const previous = node.content?.[index - 1]
      // Why: directly under text, an empty bullet's `- ` or a `---` rule is a setext underline that makes the text a heading.
      return previous?.type === 'paragraph' &&
        previous.content?.length &&
        DASH_ONLY_FIRST_LINE.test(markdown)
        ? `\n${markdown}`
        : markdown
    }
    return baseRenderMarkdown(
      node,
      { ...helpers, renderChildren, renderChild: renderItemChild },
      // Tiptap numbers a list that starts at 0 from 1.
      context?.meta?.parentAttrs?.start === 0 ? { ...context, index: context.index - 1 } : context
    )
  }
})
