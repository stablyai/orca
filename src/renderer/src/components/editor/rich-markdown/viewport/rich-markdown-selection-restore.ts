import { useLayoutEffect } from 'react'
import type { Editor } from '@tiptap/react'
import { Selection, TextSelection } from '@tiptap/pm/state'
import {
  richMarkdownSelectionCache,
  setWithLRU
} from '@/components/editor/model-lifetime/retention/editor-view-state-cache'

export function useRichMarkdownSelectionSnapshot(
  editor: Editor | null,
  viewStateKey: string,
  fileId: string,
  tabId: string
): void {
  useLayoutEffect(() => {
    if (!editor) {
      return
    }
    return () => {
      // An unmount before the restore must not replace the saved selection with the initial one.
      if (editor.isInitialized) {
        const { anchor, head } = editor.state.selection
        setWithLRU(richMarkdownSelectionCache, viewStateKey, { anchor, head }, undefined, {
          fileId,
          tabId
        })
      }
    }
  }, [editor, viewStateKey, fileId, tabId])
}

export function restoreRichMarkdownSelection(editor: Editor, viewStateKey: string): void {
  const saved = richMarkdownSelectionCache.get(viewStateKey)
  if (saved) {
    setClampedRichMarkdownSelection(editor, saved)
    return
  }
  // A document that loads without a text block starts fully selected, so the first key would replace it.
  const { doc, tr } = editor.state
  editor.view.dispatch(tr.setSelection(Selection.atStart(doc)))
}

/** The document can be shorter than when the offsets were read. */
export function setClampedRichMarkdownSelection(
  editor: Editor,
  { anchor, head }: { anchor: number; head: number }
): void {
  const { doc, tr } = editor.state
  const resolve = (position: number) => doc.resolve(Math.min(position, doc.content.size))
  editor.view.dispatch(tr.setSelection(TextSelection.between(resolve(anchor), resolve(head))))
}
