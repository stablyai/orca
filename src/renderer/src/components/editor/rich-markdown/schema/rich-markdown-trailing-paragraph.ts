import type { Editor } from '@tiptap/core'
import { TrailingNode } from '@tiptap/extensions'
import { isHistoryTransaction, undoDepth } from '@tiptap/pm/history'
import { Fragment, type Node as ProseMirrorNode } from '@tiptap/pm/model'
import { Plugin, PluginKey, Transaction, type EditorState } from '@tiptap/pm/state'
import { getPageTitleSerializationSlice } from './rich-markdown-placeholder'

type TrailingParagraph = {
  node: ProseMirrorNode | null
  /** An undo or redo may rebuild the paragraph, so `scaffoldAt` tells then, instead of `node`. */
  isRestored: boolean
  /** Whether the document last ended in the scaffold at each undo depth. */
  scaffoldAt: readonly boolean[]
  depth: number
}

const trailingParagraph = new PluginKey<TrailingParagraph>('richMarkdownTrailingParagraph')

export function readTrailingScaffold(state: EditorState): ProseMirrorNode | null {
  const trailing = trailingParagraph.getState(state)
  const last = state.doc.lastChild
  if (!trailing || !last) {
    return null
  }
  const isScaffold = trailing.isRestored
    ? trailing.scaffoldAt[undoDepth(state)] && last.type.name === 'paragraph' && !last.childCount
    : trailing.node === last
  return isScaffold ? last : null
}

function isOutsideChange(transaction: Transaction): boolean {
  const cause: unknown = transaction.getMeta('appendedTransaction')
  const root = cause instanceof Transaction ? cause : transaction
  return root.getMeta('addToHistory') === false
}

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
      new Plugin<TrailingParagraph>({
        key: trailingParagraph,
        state: {
          init: () => ({ node: null, isRestored: false, scaffoldAt: [], depth: 0 }),
          apply(transaction, trailing, oldState) {
            const isRestored = isHistoryTransaction(transaction)
            if (!transaction.docChanged && !isRestored) {
              return trailing
            }
            const previous = readTrailingScaffold(oldState)
            const depth = undoDepth(oldState)
            // Only a history that drops its oldest steps gets shorter by an edit.
            const dropped =
              !trailing.isRestored && depth < trailing.depth ? trailing.depth + 1 - depth : 0
            const scaffoldAt = trailing.scaffoldAt.slice(dropped)
            scaffoldAt[depth] = previous !== null
            if (!transaction.docChanged) {
              // A reload took the older states away, so undo and redo stay at this document.
              scaffoldAt.fill(previous !== null)
            }
            const next = { isRestored, scaffoldAt, depth }
            const inserted: unknown = transaction.getMeta(trailingParagraph)
            const last = transaction.doc.lastChild
            if (!isRestored && !previous && inserted === last && isOutsideChange(transaction)) {
              // The note got another end from outside, and undo keeps that end.
              scaffoldAt.fill(true)
            }
            if (isRestored || (last && inserted === last)) {
              return { ...next, node: last }
            }
            if (!previous) {
              return { ...next, node: null }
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
            const node = !touched && last === previous ? previous : null
            if (!node && isOutsideChange(transaction)) {
              scaffoldAt.fill(false)
            }
            return { ...next, node }
          }
        }
      })
    ]
  }
})

export function immediatelyBeforeTrailingParagraph(editor: Editor): boolean {
  const { doc, selection } = editor.state
  const synthetic = readTrailingScaffold(editor.state)
  // Only the closing token for each ancestor may separate the caret from the click target.
  return (
    !!synthetic &&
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

/** What gets saved: no trailing scaffold, no empty visual page-title slot, and no breaks that a file cannot hold. */
export function getRichMarkdownSerializationDocument(editor: Editor): ProseMirrorNode {
  const document = editor.state.doc
  const synthetic = readTrailingScaffold(editor.state)
  const endPos = synthetic ? document.content.size - synthetic.nodeSize : document.content.size
  const slice = getPageTitleSerializationSlice(editor.state, endPos)
  if (slice?.empty) {
    return document.type.createAndFill() ?? document.copy(Fragment.empty)
  }
  return withoutEdgeBreaks(
    slice || synthetic
      ? document.copy(document.content.cut(slice?.start ?? 0, slice?.end ?? endPos))
      : document
  )
}
