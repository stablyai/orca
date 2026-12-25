import { useLayoutEffect } from 'react'
import type { Editor } from '@tiptap/react'
import { TextSelection } from '@tiptap/pm/state'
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
  if (!saved) {
    return
  }
  const { doc, tr } = editor.state
  // The file can be shorter than when the selection was saved.
  const resolve = (position: number) => doc.resolve(Math.min(position, doc.content.size))
  editor.view.dispatch(
    tr.setSelection(TextSelection.between(resolve(saved.anchor), resolve(saved.head)))
  )
}
