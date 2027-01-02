import { useEffect, type RefObject } from 'react'
import type { Editor } from '@tiptap/react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { autoFocusRichEditor } from './rich-markdown-auto-focus'
import { matchesPendingEditorFocusRequest } from '../../commands/pending-editor-focus-request'
import { appStoreActions } from '@/store/actions'
import { leaveFocusToNoteBox } from '@/components/diff-comments/note-edit-focus'
import { wasViewLeftInSavedNote } from '@/components/diff-comments/use-note-box-in-use'
import { typingFocusTarget } from '@/components/languages/focus-return'

type PendingFocusOptions = {
  editor: Editor | null
  fileId: string
  noteViewKey: string
  viewStateId: string
  worktreeId: string
  rootRef: RefObject<HTMLDivElement | null>
  cancelAutoFocusRef: RefObject<(() => void) | null>
}

/** Keep pane-scoped focus handoffs armed across Tiptap replacement until focus lands or TTL expires, preventing later remount focus theft. */
export function useRichMarkdownPendingFocus({
  editor,
  fileId,
  noteViewKey,
  viewStateId,
  worktreeId,
  rootRef,
  cancelAutoFocusRef
}: PendingFocusOptions): void {
  const pendingEditorFocusRequest = useAppStoreKey(
    'pendingEditorFocusRequest',
    (pendingEditorFocusRequest) => {
      const request = pendingEditorFocusRequest
      return matchesPendingEditorFocusRequest(request, { fileId, worktreeId, viewStateId })
        ? request
        : null
    }
  )
  const consumeEditorFocusRequest = appStoreActions.consumeEditorFocusRequest

  useEffect(() => {
    if (!pendingEditorFocusRequest) {
      return
    }
    if (pendingEditorFocusRequest.expiresAt <= Date.now()) {
      consumeEditorFocusRequest(pendingEditorFocusRequest.token)
      return
    }
    if (!editor || editor.isDestroyed) {
      return
    }
    // Only typing elsewhere revokes the handoff: an explorer row or menu trigger may take focus after the open.
    const isTypingElsewhere = (): boolean => {
      const target = typingFocusTarget()
      return (
        target !== null &&
        target !== pendingEditorFocusRequest.focusedAtOpen?.deref() &&
        rootRef.current?.contains(target) !== true
      )
    }
    if (isTypingElsewhere()) {
      consumeEditorFocusRequest(pendingEditorFocusRequest.token)
      return
    }
    if (wasViewLeftInSavedNote(noteViewKey)) {
      leaveFocusToNoteBox(document.body)
      consumeEditorFocusRequest(pendingEditorFocusRequest.token)
      return
    }
    let consumed = false
    const consumeIfFocused = (): void => {
      if (
        consumed ||
        (rootRef.current?.contains(document.activeElement) !== true && !editor.isFocused)
      ) {
        return
      }
      consumed = true
      consumeEditorFocusRequest(pendingEditorFocusRequest.token)
    }
    editor.on('focus', consumeIfFocused)
    cancelAutoFocusRef.current?.()
    cancelAutoFocusRef.current = autoFocusRichEditor(editor, rootRef.current, {
      force: true,
      shouldFocus: () => pendingEditorFocusRequest.expiresAt > Date.now() && !isTypingElsewhere()
    })
    const expiryTimer = window.setTimeout(() => {
      cancelAutoFocusRef.current?.()
      cancelAutoFocusRef.current = null
      consumeEditorFocusRequest(pendingEditorFocusRequest.token)
    }, pendingEditorFocusRequest.expiresAt - Date.now())
    consumeIfFocused()
    return () => {
      window.clearTimeout(expiryTimer)
      editor.off('focus', consumeIfFocused)
    }
  }, [
    cancelAutoFocusRef,
    consumeEditorFocusRequest,
    editor,
    noteViewKey,
    pendingEditorFocusRequest,
    rootRef
  ])
}
