import Image from '@tiptap/extension-image'
import type { Editor, JSONContent } from '@tiptap/core'
import { RichMarkdownLink } from './rich-markdown-link-mark'
import { rangeHasProtectedContent } from '../schema/rich-markdown-mark-input-rule'

const isLinkedImage = (node: JSONContent): boolean =>
  node.type === 'image' && !!node.marks?.some((mark) => mark.type === 'link')

export const RichMarkdownImage = Image.extend({
  addInputRules() {
    return (this.parent?.() ?? []).map((rule) => {
      const { handler } = rule
      rule.handler = (props) => {
        // The greedy image pattern spans earlier `![` text, which can swallow a link typed in between.
        const { doc } = props.state
        return rangeHasProtectedContent(doc, props.range.from, props.range.to)
          ? null
          : handler(props)
      }
      return rule
    })
  },
  renderMarkdown(node, helpers, context) {
    const image = Image.config.renderMarkdown?.(node, helpers, context) ?? ''
    const link = node.marks?.find((mark) => mark.type === 'link')
    return link
      ? (RichMarkdownLink.config.renderMarkdown?.(
          link,
          { ...helpers, renderChildren: () => image },
          context
        ) ?? image)
      : image
  }
})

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
