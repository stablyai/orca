import Image from '@tiptap/extension-image'
import { InputRule, type Editor, type JSONContent } from '@tiptap/core'
import { isGfmAutolinkText, renderRichMarkdownLink } from './rich-markdown-link-mark'

const isLinkedImage = (node: JSONContent): boolean =>
  node.type === 'image' && !!node.marks?.some((mark) => mark.type === 'link')

function hasUnmatchedOpeningBracket(text: string): boolean {
  let depth = 0
  for (const [token] of text.matchAll(/\\.|[[\]]/g)) {
    if (token === '[') {
      depth++
    } else if (token === ']' && depth > 0) {
      depth--
    }
  }
  return depth > 0
}

export const RichMarkdownImage = Image.extend({
  addInputRules() {
    // An earlier incomplete image must not consume a link or another image as its alt text.
    const [rule] = this.parent!()
    return [
      new InputRule({
        find: /(?:^|\s)(!\[((?:(?!\]\(|!\[).)*)\]\((\S+)(?:\s+["'](\S+)["'])?\))$/,
        handler: (props) => {
          const { state, range, match } = props
          const start = range.from + match[0].indexOf('![')
          const label = state.doc.slice(start, start + 2 + match[2].length).content.content
          const alt = label.map(({ marks, text = '' }) =>
            marks.some((mark) => mark.type.spec.code) ? '' : text
          )
          // A declined link can leave an unmatched '[' in the proposed alt text.
          if (hasUnmatchedOpeningBracket(alt.join('').slice(2))) {
            return null
          }
          // Pasted URLs are linked automatically; only a link with its own label must survive.
          if (
            label.every(
              ({ marks, text = '' }) =>
                !state.schema.marks.link.isInSet(marks) || isGfmAutolinkText(text)
            )
          ) {
            state.tr.setMeta('mayReplaceLink', true)
          }
          return rule.handler(props)
        }
      })
    ]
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
