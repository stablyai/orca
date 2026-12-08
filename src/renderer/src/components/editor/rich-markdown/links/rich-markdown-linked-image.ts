import Image from '@tiptap/extension-image'
import type { JSONContent, MarkdownParseHelpers, MarkdownToken } from '@tiptap/core'

type LinkAttrs = { href: string; title: string | null }

// @tiptap/markdown puts a parsed mark on text nodes only, so an image inside a link lost its link.
function markLinkedImages(content: JSONContent[], attrs: LinkAttrs): JSONContent[] {
  return content.map((node) =>
    node.type === 'image'
      ? { ...node, marks: [...(node.marks ?? []), { type: 'link', attrs }] }
      : node
  )
}

export const parseLinkMarkdown = (
  token: MarkdownToken,
  helpers: MarkdownParseHelpers
): ReturnType<MarkdownParseHelpers['applyMark']> => {
  const attrs = { href: String(token.href), title: token.title || null }
  const inline = helpers.parseInline(token.tokens ?? [])
  return helpers.applyMark('link', markLinkedImages(inline, attrs), attrs)
}

const baseRenderMarkdown = Image.config.renderMarkdown

// The serializer opens link marks only from text nodes, so a linked image has to wrap itself.
export const RichMarkdownImage = Image.extend({
  renderMarkdown(node, helpers, ctx) {
    const image = baseRenderMarkdown?.(node, helpers, ctx) ?? ''
    const link = node.marks?.find((mark) => mark.type === 'link')
    const href = link?.attrs?.href
    if (typeof href !== 'string') {
      return image
    }
    const title = link?.attrs?.title
    return title ? `[${image}](${href} "${title}")` : `[${image}](${href})`
  }
})
