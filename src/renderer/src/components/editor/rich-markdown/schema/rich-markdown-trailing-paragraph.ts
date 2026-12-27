import type { Editor } from '@tiptap/core'
import { TrailingNode } from '@tiptap/extensions'
import { Fragment, type Node as ProseMirrorNode } from '@tiptap/pm/model'
import { Plugin, PluginKey } from '@tiptap/pm/state'

const trailingParagraph = new PluginKey<ProseMirrorNode | null>('richMarkdownTrailingParagraph')

// The click target below a final quote/list is UI scaffolding until the user edits it.
export const RichMarkdownTrailingParagraph = TrailingNode.extend({
  addProseMirrorPlugins() {
    const plugins = (this.parent?.() ?? []).map((plugin) => {
      const append = plugin.spec.appendTransaction
      if (!append) {
        return plugin
      }
      return new Plugin({
        ...plugin.spec,
        appendTransaction(transactions, oldState, state) {
          const transaction = append.call(plugin, transactions, oldState, state)
          if (transaction) {
            transaction.setMeta(trailingParagraph, transaction.doc.lastChild)
          }
          return transaction
        }
      })
    })
    return [
      ...plugins,
      new Plugin<ProseMirrorNode | null>({
        key: trailingParagraph,
        state: {
          init: () => null,
          apply(transaction, previous, oldState) {
            const inserted: unknown = transaction.getMeta(trailingParagraph)
            if (inserted === transaction.doc.lastChild && transaction.doc.lastChild) {
              return transaction.doc.lastChild
            }
            if (!previous || !transaction.docChanged) {
              return previous
            }
            let start = oldState.doc.content.size - previous.nodeSize
            let touched = false
            for (const map of transaction.mapping.maps) {
              map.forEach((from, to) => {
                if (from <= start + previous.nodeSize && to > start) {
                  touched = true
                }
              })
              start = map.map(start, 1)
            }
            return !touched && transaction.doc.lastChild === previous ? previous : null
          }
        }
      })
    ]
  }
})

export function immediatelyBeforeTrailingParagraph(editor: Editor): boolean {
  const { doc, selection } = editor.state
  const synthetic = trailingParagraph.getState(editor.state)
  // Only the closing token for each ancestor may separate the caret from the click target.
  return (
    !!synthetic &&
    doc.lastChild === synthetic &&
    selection.empty &&
    selection.$from.parent.isTextblock &&
    selection.from + selection.$from.depth === doc.content.size - synthetic.nodeSize
  )
}

/** Drops the line breaks at either end of a paragraph or heading, which Markdown cannot hold. */
function withoutEdgeBreaks(node: ProseMirrorNode): ProseMirrorNode {
  // A table cell saves its breaks as `<br>`.
  if (node.type.name === 'table') {
    return node
  }
  if (!node.isTextblock) {
    const children = node.children.map(withoutEdgeBreaks)
    return children.some((child, index) => child !== node.children[index])
      ? node.copy(Fragment.from(children))
      : node
  }
  if (node.type.name !== 'paragraph' && node.type.name !== 'heading') {
    return node
  }
  // A break inside a mark can be held, as in a link whose closing `](` starts a new line.
  const text = node.children
    .map((child) => {
      const isPlain = child.marks.length === 0
      return isPlain && child.type.name === 'hardBreak'
        ? '\n'
        : (isPlain && child.text) || '\ufffc'.repeat(child.nodeSize)
    })
    .join('')
  let from = 0
  while (text[from] === ' ' || text[from] === '\n') {
    from++
  }
  let to = text.length
  while (to > from && (text[to - 1] === ' ' || text[to - 1] === '\n')) {
    to--
  }
  const start = text.lastIndexOf('\n', from) + 1
  const end = text.indexOf('\n', to)
  return start > 0 || end !== -1 ? node.cut(start, end === -1 ? text.length : end) : node
}

/** What gets saved: no trailing scaffold, and no breaks that a file cannot hold. */
export function getRichMarkdownSerializationDocument(editor: Editor): ProseMirrorNode {
  const document = editor.state.doc
  const synthetic = trailingParagraph.getState(editor.state)
  return withoutEdgeBreaks(
    synthetic && document.lastChild === synthetic
      ? document.copy(document.content.cut(0, document.content.size - synthetic.nodeSize))
      : document
  )
}
