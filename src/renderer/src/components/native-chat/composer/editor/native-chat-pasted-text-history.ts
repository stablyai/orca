import type { Node } from '@tiptap/pm/model'
import { readNativeChatComposerDraft } from '../../drafts/native-chat-composer-draft-store'
import { nativeChatPastedTextId } from '../../paste/native-chat-pasted-text-reference'

/** A grouped Undo can cross a reconstructed atom; its intermediate documents retain the path. */
export function createNativeChatPastedTextHistory(scope: string) {
  const paths = new WeakMap<Node['attrs'], string>()
  return (doc: Node, before: readonly Node[] = []): Record<string, string> => {
    const saved = readNativeChatComposerDraft(scope).pastedTextFiles
    const current: Record<string, string> = {}
    const missing: Node['attrs'][] = []
    doc.descendants((node) => {
      const id = nativeChatPastedTextId(String(node.attrs.token ?? ''))
      const path = id ? (saved?.[id] ?? paths.get(node.attrs)) : undefined
      if (id && path) {
        paths.set(node.attrs, path)
        current[id] = path
      } else if (id) {
        missing.push(node.attrs)
      }
    })
    // Only a pill rebuilt within this change needs the earlier documents, so most edits skip them.
    if (missing.length > 0) {
      const carried: Record<string, string> = {}
      for (const previous of before) {
        previous.descendants((node) => {
          const id = nativeChatPastedTextId(String(node.attrs.token ?? ''))
          const path = paths.get(node.attrs)
          if (id && path) {
            carried[id] = path
          }
        })
      }
      for (const attrs of missing) {
        const id = nativeChatPastedTextId(String(attrs.token ?? ''))!
        if (carried[id]) {
          paths.set(attrs, carried[id])
          current[id] = carried[id]
        }
      }
    }
    return current
  }
}
