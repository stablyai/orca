import type { Fragment, Node } from '@tiptap/pm/model'
import { readNativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import { nativeChatPastedTextId } from '@/store/native-chat/drafts/native-chat-pasted-text-reference'

/** A grouped Undo can cross a reconstructed atom; its intermediate documents retain the path. */
export function createNativeChatPastedTextHistory(scope: string) {
  const paths = new WeakMap<Node['attrs'], string>()
  return (doc: Node | Fragment, before: readonly Node[] = []): Record<string, string> => {
    const saved = readNativeChatComposerDraft(scope).pastedTextFiles
    let carried: Record<string, string> | undefined
    // Only a pill rebuilt within this change needs the earlier documents, so most edits skip them.
    const carriedPath = (id: string): string | undefined => {
      if (!carried) {
        const found: Record<string, string> = {}
        for (const previous of before) {
          previous.descendants((node) => {
            const previousId = nativeChatPastedTextId(String(node.attrs.token ?? ''))
            const path = paths.get(node.attrs)
            if (previousId && path) {
              found[previousId] = path
            }
          })
        }
        carried = found
      }
      return carried[id]
    }
    const current: Record<string, string> = {}
    doc.descendants((node) => {
      const id = nativeChatPastedTextId(String(node.attrs.token ?? ''))
      const path = id ? (saved?.[id] ?? paths.get(node.attrs) ?? carriedPath(id)) : undefined
      if (id && path) {
        paths.set(node.attrs, path)
        current[id] = path
      }
    })
    return current
  }
}
