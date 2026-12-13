import { ListItem } from '@tiptap/extension-list'

const baseParseMarkdown = ListItem.config.parseMarkdown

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
  }
})
