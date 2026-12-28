import Image from '@tiptap/extension-image'
import type { Editor, JSONContent } from '@tiptap/core'
import { renderRichMarkdownLink } from './rich-markdown-link-mark'

const isLinkedImage = (node: JSONContent): boolean =>
  node.type === 'image' && !!node.marks?.some((mark) => mark.type === 'link')

export const RichMarkdownImage = Image.extend({
  addInputRules() {
    // An earlier incomplete image must not consume a link or another image as its alt text.
    const [rule] = this.parent!()
    rule.find = /(?:^|\s)(!\[((?:(?!\]\(|!\[).)*)\]\((\S+)(?:\s+["'](\S+)["'])?\))$/
    // A declined link can leave an unmatched '[' in the proposed alt text.
    const { handler } = rule
    rule.handler = (props) => {
      const alt = props.match[2]
      let depth = 0
      for (let i = 0; i < alt.length; i++) {
        if (alt[i] === '\\') {
          i++
        } else if (alt[i] === '[') {
          depth++
        } else if (alt[i] === ']' && depth > 0) {
          depth--
        }
      }
      return depth === 0 ? handler(props) : null
    }
    return [rule]
  },
  renderMarkdown(node, helpers, context) {
    const image = Image.config.renderMarkdown?.call(this, node, helpers, context) ?? ''
    const link = node.marks?.find((mark) => mark.type === 'link')
    return link ? renderRichMarkdownLink(link, { ...helpers, renderChildren: () => image }) : image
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
