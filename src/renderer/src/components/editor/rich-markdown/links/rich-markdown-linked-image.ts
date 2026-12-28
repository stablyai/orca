import Image from '@tiptap/extension-image'
import { InputRule, type Editor, type JSONContent } from '@tiptap/core'
import type { Node } from '@tiptap/pm/model'
import { prepareCodeText } from '../document/rich-markdown-code-spans'
import { isGfmAutolinkText, renderRichMarkdownLink } from './rich-markdown-link-mark'

const isLinkedImage = (node: JSONContent): boolean =>
  node.type === 'image' && !!node.marks?.some((mark) => mark.type === 'link')

const isCode = (node: Node): boolean => node.marks.some((mark) => mark.type.spec.code)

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
    const [rule] = Image.config.addInputRules!.call(this)
    return [
      new InputRule({
        find: /(?:^|\s)(!\[((?:(?!\]\(|!\[).)*)\]\((\S+)(?:\s+["'](\S+)["'])?\))$/,
        handler: (props) => {
          const { state, range, match } = props
          const start = range.from + match[0].indexOf('![')
          const end = start + 2 + match[2].length
          const alt = state.doc.slice(start + 2, end).content.content
          // A declined link can leave an unmatched '[' in the proposed alt text.
          if (
            hasUnmatchedOpeningBracket(alt.map((node) => (isCode(node) ? ' ' : node.text)).join(''))
          ) {
            return null
          }
          // The image stores Markdown alt text, so brackets in code need their backticks to reopen.
          if (/[[\]]/.test(match[2])) {
            match[2] = alt
              .map((node) =>
                isCode(node) ? `\`${prepareCodeText(node.textContent)}\`` : node.text
              )
              .join('')
          }
          // Pasted URLs are linked automatically; only a link with its own label must survive.
          if (
            state.doc
              .slice(start, end)
              .content.content.every(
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
