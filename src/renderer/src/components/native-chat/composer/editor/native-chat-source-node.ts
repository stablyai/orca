import { Node, ReactNodeViewRenderer, type Editor } from '@tiptap/react'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { Plugin, type EditorState, type Transaction } from '@tiptap/pm/state'
import { SOURCE_NODE } from '@/store/native-chat/drafts/native-chat-prompt-document-text'
import type { LinkedPromptSource } from '@/lib/workspace/creation/linked-prompt-source'
import { sourceTokenIndex } from '@/lib/workspace/creation/linked-prompt-source'
import { NativeChatSourcePill } from './NativeChatSourcePill'
import { pillsToText } from './native-chat-token-pills'

type SourceStorage = { linked: LinkedPromptSource | null; onRemoved: (() => void) | null }

declare module '@tiptap/core' {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- Tiptap Storage requires declaration merging.
  interface Storage {
    nativeChatSource?: SourceStorage
  }
}

function hasSourcePill(doc: ProseMirrorNode): boolean {
  let found = false
  doc.descendants((node) => {
    found ||= node.type.name === SOURCE_NODE
    return !found
  })
  return found
}

function pillLinkedText(state: EditorState, linked: LinkedPromptSource): Transaction | null {
  let at = -1
  state.doc.descendants((node, pos) => {
    if (at === -1 && node.isText) {
      const index = sourceTokenIndex(node.text ?? '', linked.token)
      at = index === -1 ? -1 : pos + index
    }
    return at === -1
  })
  return at === -1
    ? null
    : state.tr.replaceWith(
        at,
        at + linked.token.length,
        state.schema.nodes[SOURCE_NODE].create(linked)
      )
}

/** Shows the linked issue's number in the draft as its pill, and any other source pill as text. */
export function syncSourcePill(
  editor: Editor,
  linked: LinkedPromptSource | null,
  onRemoved: (() => void) | null
): void {
  const storage = editor.storage.nativeChatSource
  if (!storage) {
    return
  }
  storage.linked = linked
  storage.onRemoved = onRemoved
  const dispatch = (tr: Transaction | null): void => {
    if (tr) {
      editor.view.dispatch(tr.setMeta('preventUpdate', true).setMeta('addToHistory', false))
    }
  }
  dispatch(pillsToText(editor.state, SOURCE_NODE, (node) => node.attrs.token === linked?.token))
  if (linked && hasSourcePill(editor.state.doc)) {
    const tr = editor.state.tr
    editor.state.doc.descendants((node, pos) => {
      if (
        node.type.name === SOURCE_NODE &&
        (node.attrs.title !== linked.title || node.attrs.kind !== linked.kind)
      ) {
        tr.setNodeMarkup(pos, undefined, linked)
      }
    })
    if (tr.docChanged) {
      dispatch(tr)
    }
  } else if (linked) {
    dispatch(pillLinkedText(editor.state, linked))
  }
}

/** After a whole draft loads, which holds the pill as text. */
export function resyncSourcePill(editor: Editor): void {
  const storage = editor.storage.nativeChatSource
  if (storage) {
    syncSourcePill(editor, storage.linked, storage.onRemoved)
  }
}

/** The issue or PR a new workspace starts from, where the task names it; its text is the number. */
export const NativeChatSource = Node.create<object, SourceStorage>({
  name: SOURCE_NODE,
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  addStorage: () => ({ linked: null, onRemoved: null }),
  addNodeView: () => ReactNodeViewRenderer(NativeChatSourcePill),
  addAttributes: () => ({
    token: { default: '' },
    title: { default: '' },
    kind: { default: '' }
  }),
  renderText: ({ node }) => node.attrs.token,
  renderHTML: ({ node }) => ['span', { 'data-native-chat-source': '' }, node.attrs.token],
  onTransaction({ editor, transaction }) {
    // Only the user's own edit unlinks; a draft Orca loads or clears does not.
    if (
      transaction.docChanged &&
      !transaction.getMeta('preventUpdate') &&
      this.storage.linked &&
      hasSourcePill(transaction.before) &&
      !hasSourcePill(editor.state.doc)
    ) {
      this.storage.onRemoved?.()
    }
  },
  addProseMirrorPlugins() {
    const { storage } = this
    return [
      new Plugin({
        // Undo can bring back a pill whose issue is no longer linked.
        appendTransaction: (transactions, _old, state) =>
          transactions.some((tr) => tr.docChanged)
            ? pillsToText(state, SOURCE_NODE, (node) => node.attrs.token === storage.linked?.token)
            : null
      })
    ]
  }
})
