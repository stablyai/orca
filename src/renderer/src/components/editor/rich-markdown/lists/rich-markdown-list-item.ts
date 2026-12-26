import { ListItem } from '@tiptap/extension-list'
import { encodeEdgeSpaces } from '../schema/rich-markdown-prose-entities'
import { separateFromTextAbove } from './rich-markdown-list-item-child'

const baseParseMarkdown = ListItem.config.parseMarkdown
const baseRenderMarkdown = ListItem.config.renderMarkdown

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
    const renderChildren: typeof helpers.renderChildren = (nodes, separator) => {
      const markdown = encodeEdges(helpers.renderChildren(nodes, separator))
      const markerLineBlock = Array.isArray(nodes) && nodes.length === 1 ? nodes[0] : undefined
      return context?.parentType === 'bulletList' &&
        markerLineBlock === node.content?.[0] &&
        markerLineBlock?.type !== 'paragraph'
        ? markdown.replaceAll('\n', `\n${helpers.indent('')}`)
        : markdown
    }
    const renderItemChild = separateFromTextAbove(node, (child, index) =>
      encodeEdges(renderChild(child, index))
    )
    return baseRenderMarkdown(
      node,
      { ...helpers, renderChildren, renderChild: renderItemChild },
      context
    )
  }
})
