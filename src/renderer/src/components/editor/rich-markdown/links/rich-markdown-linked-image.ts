import Image from '@tiptap/extension-image'
import type { Editor, InputRule, JSONContent } from '@tiptap/core'
import { RichMarkdownLink } from './rich-markdown-link-mark'
import { hidesLinkAddress } from './rich-markdown-typed-link'

const isLinkedImage = (node: JSONContent): boolean =>
  node.type === 'image' && !!node.marks?.some((mark) => mark.type === 'link')

/** Whether an image would lose a link address or code mark in the text it replaces. */
function losesProtectedContent({
  state,
  range,
  match
}: Parameters<InputRule['handler']>[0]): boolean {
  const { code, link } = state.schema.marks
  const typingMarks = state.storedMarks ?? state.selection.$from.marks()
  const marksBeside = [range.from - 1, range.to].flatMap(
    (pos) => state.doc.nodeAt(pos)?.marks ?? []
  )
  const contentFrom = range.from + match[0].search(/\S/)
  const altEnd = range.from + match[0].lastIndexOf('](')
  let loses = false
  state.doc.nodesBetween(contentFrom, range.to, (node, pos) => {
    // An address pasted and then edited keeps its old link up to the cursor.
    const ownMarks = pos + node.nodeSize > altEnd ? [...marksBeside, ...typingMarks] : marksBeside
    loses ||=
      code.isInSet(node.marks) !== undefined ||
      (hidesLinkAddress(node, link) && !link.isInSet(node.marks)?.isInSet(ownMarks))
  })
  return loses
}

export const RichMarkdownImage = Image.extend({
  addInputRules() {
    return (this.parent?.() ?? []).map((rule) => {
      const { handler } = rule
      // The greedy image pattern spans earlier `![` text, which can swallow a link typed in between.
      rule.handler = (props) => (losesProtectedContent(props) ? null : handler(props))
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
