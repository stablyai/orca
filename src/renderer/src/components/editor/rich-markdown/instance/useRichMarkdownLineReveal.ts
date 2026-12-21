import { useEffect, type RefObject } from 'react'
import type { Editor } from '@tiptap/react'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import type { PendingEditorReveal } from '@/store/slices/editor/types/pending-editor-reveal'
import { resolveRichMarkdownSourceLine } from '../document/rich-markdown-block-source'
import { autoFocusRichEditor } from './rich-markdown-auto-focus'

export function useRichMarkdownLineReveal({
  editor,
  rootRef,
  cancelAutoFocusRef,
  cancelScrollRestore,
  request,
  content,
  lineOffset,
  revealSourceRange
}: {
  editor: Editor | null
  rootRef: RefObject<HTMLDivElement | null>
  cancelAutoFocusRef: RefObject<(() => void) | null>
  cancelScrollRestore: () => void
  request?: PendingEditorReveal | null
  content: string
  lineOffset: number
  revealSourceRange: (range: { from: number; to: number; caret: number }) => void
}): void {
  useEffect(() => {
    if (!request || !editor || editor.isDestroyed) {
      return
    }
    const apply = (): void => {
      if (
        useAppStore.getState().pendingEditorReveal !== request ||
        request.canApply?.() === false
      ) {
        return
      }
      const range = resolveRichMarkdownSourceLine(editor, content, request.line - lineOffset)
      const element = range && editor.view.nodeDOM(range.from - 1)
      if (!range || !(element instanceof HTMLElement) || !element.getClientRects().length) {
        // Leave the same view-scoped request for Monaco after it mounts.
        if (request.fileId) {
          appStoreActions.setMarkdownViewMode(request.fileId, 'source')
        }
        return
      }
      cancelScrollRestore()
      cancelAutoFocusRef.current?.()
      cancelAutoFocusRef.current = autoFocusRichEditor(editor, rootRef.current, {
        position: range.caret,
        shouldFocus: request.canApply
      })
      revealSourceRange(range)
      request.onApplied?.()
      if (useAppStore.getState().pendingEditorReveal === request) {
        appStoreActions.setPendingEditorReveal(null)
      }
    }
    if (editor.isInitialized) {
      apply()
      return
    }
    editor.on('create', apply)
    return () => {
      editor.off('create', apply)
    }
  }, [
    editor,
    rootRef,
    cancelAutoFocusRef,
    cancelScrollRestore,
    request,
    content,
    lineOffset,
    revealSourceRange
  ])
}
