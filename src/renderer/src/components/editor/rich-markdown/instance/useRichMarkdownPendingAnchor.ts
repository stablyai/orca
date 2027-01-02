import { useEffect, type RefObject } from 'react'
import type { Editor } from '@tiptap/react'
import type { PendingMarkdownAnchor } from '@/store/slices/editor/types/pending-editor-reveal'
import type { DiffComment } from '#shared/file-review/diff-comment-types'
import { dropInterruptedNoteEditCarets } from '@/components/diff-comments/note-edit-focus'
import {
  diffCommentEditKey,
  type DiffCommentOwner
} from '@/store/slices/diff-comments/diff-comment-owner'
import { scrollToAnchorInEditor } from '../../markdown/navigation/markdown-anchor-scroll'
import { autoFocusRichEditor } from './rich-markdown-auto-focus'

/** Scroll a freshly opened rich editor to the heading a `file.md#heading` link named, and put the caret there. */
export function useRichMarkdownPendingAnchor({
  editor,
  pendingAnchor,
  onPendingAnchorSettled,
  noteOwner,
  markdownComments,
  rootRef,
  cancelAutoFocusRef
}: {
  editor: Editor | null
  pendingAnchor: PendingMarkdownAnchor | null
  onPendingAnchorSettled?: () => void
  noteOwner: DiffCommentOwner | null
  markdownComments: DiffComment[]
  rootRef: RefObject<HTMLDivElement | null>
  cancelAutoFocusRef: RefObject<(() => void) | null>
}): void {
  // Runs before the review rail measures and builds its cards.
  useEffect(() => {
    if (pendingAnchor) {
      dropInterruptedNoteEditCarets(
        markdownComments.map(({ id }) => diffCommentEditKey(noteOwner, id))
      )
    }
  }, [markdownComments, noteOwner, pendingAnchor])

  useEffect(() => {
    if (!pendingAnchor || !editor || editor.isDestroyed) {
      return
    }
    const reveal = (): void => {
      // Why: consume found or not so the anchor cannot scroll a later open.
      onPendingAnchorSettled?.()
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
