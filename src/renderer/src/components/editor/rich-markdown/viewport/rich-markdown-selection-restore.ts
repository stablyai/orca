import { useLayoutEffect } from 'react'
import type { Editor } from '@tiptap/react'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { Selection, TextSelection } from '@tiptap/pm/state'
import {
  richMarkdownSelectionCache,
  setWithLRU,
  type RichMarkdownSelection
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
        setWithLRU(
          richMarkdownSelectionCache,
          viewStateKey,
          readRichMarkdownSelection(editor),
          undefined,
          { fileId, tabId }
        )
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

export function readRichMarkdownSelection(editor: Editor): RichMarkdownSelection {
  const { doc, selection } = editor.state
  const { anchor, head } = selection
  return { anchor, head, text: textBetweenPositions(doc, anchor, head) }
}

/** Keeps a range only over the text it was read from, so the next key cannot replace other text. */
export function setClampedRichMarkdownSelection(
  editor: Editor,
  { anchor, head, text }: RichMarkdownSelection
): void {
  const { doc, tr } = editor.state
  const clampedHead = Math.min(head, doc.content.size)
  const clampedAnchor = Math.min(anchor, doc.content.size)
  const start =
    textBetweenPositions(doc, clampedAnchor, clampedHead) === text ? clampedAnchor : clampedHead
  editor.view.dispatch(
    tr.setSelection(TextSelection.between(doc.resolve(start), doc.resolve(clampedHead)))
  )
}

function textBetweenPositions(doc: ProseMirrorNode, anchor: number, head: number): string {
  // The leaf placeholder keeps an image-only range from matching empty text.
  return doc.textBetween(Math.min(anchor, head), Math.max(anchor, head), '\n', '\0')
}
