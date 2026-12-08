import Image from '@tiptap/extension-image'
import type { JSONContent, MarkdownParseHelpers, MarkdownToken } from '@tiptap/core'

type LinkAttrs = { href: string; title: string | null }

const NEEDS_ANGLE_FORM = /^$|[\s()<>]/
const BACKSLASH_BEFORE_PUNCTUATION = /\\(?=[!-/:-@[-`{-~]|$)/g

// @tiptap/markdown puts a parsed mark on text nodes only, so an image inside a link lost its link.
function markLinkedImages(content: JSONContent[], attrs: LinkAttrs): JSONContent[] {
  return content.map((node) =>
    node.type === 'image'
      ? {
          ...node,
          marks: [...(node.marks ?? []), { type: 'link', attrs: { ...attrs, wrapsImage: true } }]
        }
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

// CommonMark reads a backslash as an escape only before punctuation or at the end, so `C:\docs` stays as is.
function escapeBackslashes(text: string): string {
  return text.replace(BACKSLASH_BEFORE_PUNCTUATION, '\\\\')
}

function formatDestination(href: string): string {
  const escaped = escapeBackslashes(href)
  return NEEDS_ANGLE_FORM.test(href) ? `<${escaped.replace(/[<>]/g, '\\$&')}>` : escaped
}

function formatTitle(title: string): string {
  return `"${escapeBackslashes(title).replace(/"/g, '\\"')}"`
}

const baseRenderMarkdown = Image.config.renderMarkdown

// The serializer opens link marks only from text nodes, so a linked image has to wrap itself.
// Its link mark differs from the text link (wrapsImage), so the serializer closes a text link before the image and never reopens it after.
export const RichMarkdownImage = Image.extend({
  renderMarkdown(node, helpers, ctx) {
    const image = baseRenderMarkdown?.(node, helpers, ctx) ?? ''
    const link = node.marks?.find((mark) => mark.type === 'link')
    const href = link?.attrs?.href
    if (typeof href !== 'string') {
      return image
    }
    const title = link?.attrs?.title
    const destination = formatDestination(href)
    return title
      ? `[${image}](${destination} ${formatTitle(String(title))})`
      : `[${image}](${destination})`
  }
})
