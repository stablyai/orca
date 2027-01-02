import type { JSONContent } from '@tiptap/react'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import type { EditorState, Transaction } from '@tiptap/pm/state'
import {
  COLLAPSED_PASTE_NODE,
  SIDE_CHAT_NODE,
  SOURCE_NODE
} from '@/store/native-chat/drafts/native-chat-prompt-document-text'

/** Pills of one kind where `keep` says no go back to the text they stand for. */
export function pillsToText(
  state: EditorState,
  type: string,
  keep: (node: ProseMirrorNode, pos: number) => boolean
): Transaction | null {
  const found: { pos: number; node: ProseMirrorNode }[] = []
  state.doc.descendants((node, pos) => {
    if (node.type.name === type && !keep(node, pos)) {
      found.push({ pos, node })
    }
  })
  if (found.length === 0) {
    return null
  }
  const tr = state.tr
  for (const { pos, node } of found.toReversed()) {
    tr.replaceWith(pos, pos + node.nodeSize, state.schema.text(String(node.attrs.token)))
  }
  return tr
}

function collapsedPasteToInlineNodes(text: string): JSONContent[] {
  const lines = text.split('\n')
  const nodes: JSONContent[] = []
  lines.forEach((line, index) => {
    if (index > 0) {
      nodes.push({ type: 'hardBreak' })
    }
    if (line !== '') {
      nodes.push({ type: 'text', text: line })
    }
  })
  return nodes
}

/** Saved drafts hold these pills as their text, so a build or window without them keeps the draft. */
export function withTokenPillsAsText(node: JSONContent): JSONContent {
  if (!node.content) {
    return node
  }
  const content: JSONContent[] = []
  const push = (next: JSONContent): void => {
    const previous = content.at(-1)
    if (next.type === 'text' && previous?.type === 'text' && !next.marks && !previous.marks) {
      content[content.length - 1] = {
        ...previous,
        text: `${previous.text ?? ''}${next.text ?? ''}`
      }
    } else {
      content.push(next)
    }
  }
  for (const child of node.content) {
    if (child.type === COLLAPSED_PASTE_NODE) {
      for (const piece of collapsedPasteToInlineNodes(String(child.attrs?.text ?? ''))) {
        push(piece)
      }
    } else {
      push(
        child.type === SIDE_CHAT_NODE || child.type === SOURCE_NODE
          ? { type: 'text', text: String(child.attrs?.token ?? '') }
          : withTokenPillsAsText(child)
      )
    }
  }
  return { ...node, content }
}
