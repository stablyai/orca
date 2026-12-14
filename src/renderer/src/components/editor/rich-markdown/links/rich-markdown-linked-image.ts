import Image from '@tiptap/extension-image'
import type { Editor, JSONContent, MarkdownParseHelpers, MarkdownToken } from '@tiptap/core'
import { formatMarkdownDestination } from './rich-markdown-link-destination'

const isLinkedImage = (node: JSONContent): boolean =>
  node.type === 'image' && !!node.marks?.some((mark) => mark.type === 'link')

// @tiptap/markdown applies a parsed mark to text nodes only, so an image inside a link lost its target.
export function parseLinkMarkdown(
  token: MarkdownToken,
  helpers: MarkdownParseHelpers
): ReturnType<MarkdownParseHelpers['applyMark']> {
  const attrs = { href: token.href, title: token.title || null }
  const content = helpers
    .parseInline(token.tokens ?? [])
    .map((node) =>
      node.type === 'image'
        ? { ...node, marks: [...(node.marks ?? []), { type: 'link', attrs }] }
        : node
    )
  return helpers.applyMark('link', content, attrs)
}

export const RichMarkdownImage = Image.extend({
  renderMarkdown(node, helpers, ctx) {
    const image = Image.config.renderMarkdown?.(node, helpers, ctx) ?? ''
    const link = node.marks?.find((mark) => mark.type === 'link')?.attrs
    if (!link) {
      return image
    }
    const title = link.title ? ` "${String(link.title).replace(/["\\]/g, '\\$&')}"` : ''
    return `[${image}](${formatMarkdownDestination(link.href ?? '')}${title})`
  }
})

/** A linked image writes its own link, so the serializer must not reopen the text link around it. */
export function separateLinkedImages(editor: Editor): void {
  const manager = editor.markdown!
  const renderNodes = manager.renderNodes.bind(manager)
  manager.renderNodes = (nodes, ...args) =>
    renderNodes(
      Array.isArray(nodes) && nodes.some(isLinkedImage)
        ? nodes.map((node) =>
            isLinkedImage(node)
              ? {
                  ...node,
                  marks: node.marks?.map((mark) =>
                    mark.type === 'link' ? { ...mark, attrs: { ...mark.attrs, image: true } } : mark
                  )
                }
              : node
          )
        : nodes,
      ...args
    )
}
