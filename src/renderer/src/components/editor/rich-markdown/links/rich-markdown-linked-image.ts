import Image from '@tiptap/extension-image'
import type { Editor, JSONContent, MarkdownTokenizer } from '@tiptap/core'
import { renderRichMarkdownLink } from './rich-markdown-link-mark'
import { parseMarkdownWikiImage } from '@/lib/editor/markdown/markdown-wiki-images'
import {
  skipInlineTransportStartScan,
  type RichMarkdownSourceTransport
} from '../document/rich-markdown-source-transport'

const isLinkedImage = (node: JSONContent): boolean =>
  node.type === 'image' && !!node.marks?.some((mark) => mark.type === 'link')

export const RichMarkdownImage = Image.extend({
  addAttributes() {
    return { ...this.parent?.(), wikiImageBody: { default: null, rendered: false } }
  },
  parseMarkdown(token, helpers) {
    if (typeof token.wikiImageBody === 'string') {
      const image = parseMarkdownWikiImage(token.wikiImageBody)
      if (image) {
        return helpers.createNode('image', { ...image, wikiImageBody: token.wikiImageBody })
      }
    }
    return Image.config.parseMarkdown?.call(this, token, helpers) ?? []
  },
  renderMarkdown(node, helpers, context) {
    const body = node.attrs?.wikiImageBody
    const image =
      typeof body === 'string'
        ? `![[${body}]]`
        : (Image.config.renderMarkdown?.call(this, node, helpers, context) ?? '')
    const link = node.marks?.find((mark) => mark.type === 'link')
    return link ? renderRichMarkdownLink(link, { ...helpers, renderChildren: () => image }) : image
  }
})

export function createWikiImageTokenizer(
  transport: RichMarkdownSourceTransport
): MarkdownTokenizer {
  return {
    name: 'image',
    level: 'inline',
    start: skipInlineTransportStartScan,
    tokenize(source) {
      const match = transport.match(source, 'wiki-image')
      return match ? { type: 'image', raw: match.raw, wikiImageBody: match.value } : undefined
    }
  }
}

/** A linked image writes its own link; a distinct mark attr makes the serializer close the text link before it. */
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
