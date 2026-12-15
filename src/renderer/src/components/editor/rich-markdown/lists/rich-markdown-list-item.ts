import { ListItem } from '@tiptap/extension-list'

const baseParseMarkdown = ListItem.config.parseMarkdown
const baseRenderMarkdown = ListItem.config.renderMarkdown

const DASH_ONLY_FIRST_LINE = /^-[- ]*(?:\n|$)/

// marked leads an item whose first line is blank (`- \n  text`) with one `space` token, which Tiptap's parser does not expect.
export const RichMarkdownListItem = ListItem.extend({
  parseMarkdown: (token, helpers) => {
    if (token.tokens?.[0]?.type !== 'space') {
      return baseParseMarkdown?.(token, helpers) ?? []
    }
    const parsed = baseParseMarkdown?.({ ...token, tokens: token.tokens.slice(1) }, helpers) ?? []
    if (Array.isArray(parsed) || !('type' in parsed) || parsed.content?.[0]?.type === 'paragraph') {
      return parsed
    }
    // A blank first line followed by a block child is an empty item holding that block; listItem needs a leading paragraph.
    return { ...parsed, content: [{ type: 'paragraph', content: [] }, ...(parsed.content ?? [])] }
  },
  renderMarkdown: (node, helpers, context) => {
    const { renderChild } = helpers
    if (!baseRenderMarkdown || !renderChild) {
      return baseRenderMarkdown?.(node, helpers, context) ?? ''
    }
    const renderItemChild: typeof renderChild = (child, index) => {
      const markdown = renderChild(child, index)
      const previous = node.content?.[index - 1]
      // Why: directly under text, an empty bullet's `- ` or a `---` rule is a setext underline that makes the text a heading.
      return previous?.type === 'paragraph' &&
        previous.content?.length &&
        DASH_ONLY_FIRST_LINE.test(markdown)
        ? `\n${markdown}`
        : markdown
    }
    return baseRenderMarkdown(node, { ...helpers, renderChild: renderItemChild }, context)
  }
})
