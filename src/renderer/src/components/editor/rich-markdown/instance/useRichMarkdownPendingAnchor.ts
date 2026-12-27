import { useEffect, type RefObject } from 'react'
import type { Editor } from '@tiptap/react'
import type { PendingMarkdownAnchor } from '@/store/slices/editor/types/pending-editor-reveal'
import { finishMathDrawing } from '../schema/rich-markdown-math-drawing'
import { scrollToAnchorInEditor } from '../../markdown/navigation/markdown-anchor-scroll'
import { autoFocusRichEditor } from './rich-markdown-auto-focus'

/** Scroll a freshly opened rich editor to the heading a `file.md#heading` link named, and put the caret there. */
export function useRichMarkdownPendingAnchor({
  editor,
  pendingAnchor,
  onPendingAnchorSettled,
  rootRef,
  cancelAutoFocusRef
}: {
  editor: Editor | null
  pendingAnchor: PendingMarkdownAnchor | null
  onPendingAnchorSettled?: () => void
  rootRef: RefObject<HTMLDivElement | null>
  cancelAutoFocusRef: RefObject<(() => void) | null>
}): void {
  useEffect(() => {
    if (!pendingAnchor || !editor || editor.isDestroyed) {
      return
    }
    const reveal = (): void => {
      // Why: consume found or not so the anchor cannot scroll a later open.
      onPendingAnchorSettled?.()
      finishMathDrawing(editor.view.dom)
      const heading = scrollToAnchorInEditor(rootRef.current, pendingAnchor.anchor)
      if (heading && editor.view.dom.contains(heading)) {
        // Why: replace the start-of-document autofocus so typing edits at the heading instead of jumping to the top.
        cancelAutoFocusRef.current?.()
        cancelAutoFocusRef.current = autoFocusRichEditor(editor, rootRef.current, {
          position: editor.view.posAtDOM(heading, 0)
        })
      }
    }
    if (editor.isInitialized) {
      reveal()
      return
    }
    // Why: Tiptap emits create after mounting the view, once onCreate scheduled the start-of-document autofocus that reveal replaces.
    editor.on('create', reveal)
    return () => {
      editor.off('create', reveal)
    }
  }, [cancelAutoFocusRef, editor, onPendingAnchorSettled, pendingAnchor, rootRef])
}
