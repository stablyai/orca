import Image from '@tiptap/extension-image'
import { formatMarkdownDestination } from '../links/rich-markdown-link-destination'

export const RichMarkdownImage = Image.extend({
  renderMarkdown(node, helpers, ctx) {
    const src = node.attrs?.src && formatMarkdownDestination(node.attrs.src)
    return Image.config.renderMarkdown!({ ...node, attrs: { ...node.attrs, src } }, helpers, ctx)
  }
})
