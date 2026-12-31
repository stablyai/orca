import { useLayoutEffect } from 'react'
import type { Editor } from '@tiptap/react'
import { Selection, TextSelection } from '@tiptap/pm/state'
import {
  richMarkdownSelectionCache,
  setWithLRU,
  type RichMarkdownSelection
} from '@/lib/editor/view-state/editor-view-state-cache'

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
  // The empty line below a last block without text only comes with the first transaction.
  editor.view.dispatch(editor.state.tr)
  const { doc, tr } = editor.state
  // The first key would replace a selected document, or a selected first block such as a logo.
  const firstText = Selection.findFrom(doc.resolve(0), 1, true)
  editor.view.dispatch(tr.setSelection(firstText ?? Selection.atStart(doc)))
}

export function readRichMarkdownSelection(editor: Editor): RichMarkdownSelection {
  const { anchor, head } = editor.state.selection
  return { anchor, head, text: textBetweenPositions(editor, anchor, head) }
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
    textBetweenPositions(editor, clampedAnchor, clampedHead) === text ? clampedAnchor : clampedHead
  editor.view.dispatch(
    tr.setSelection(TextSelection.between(doc.resolve(start), doc.resolve(clampedHead)))
  )
}

function textBetweenPositions(editor: Editor, anchor: number, head: number): string {
  // Leaves have no text; their Markdown, unlike their attributes, is the same after a reload.
  return editor.state.doc.textBetween(
    Math.min(anchor, head),
    Math.max(anchor, head),
    '\n',
    (leaf) => `\0${editor.markdown!.renderNodeToMarkdown(leaf.toJSON())}\0`
  )
}
