import { useEffect, type RefObject } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useEditorAutoFocusOwnerRef } from './editor-command-owner-context'
import { matchesPendingEditorFocusRequest } from './pending-editor-focus-request'
import { appStoreActions } from '@/store/actions'

export type ViewerFocusPane = { file: { id: string; worktreeId: string }; viewStateId: string }

/**
 * Claims an open's focus handoff for a viewer that has no text editor (PDF, Markdown preview), so
 * keys like PageUp/PageDown and Find reach the document instead of the panel that opened it.
 */
export function useViewerPendingFocus(
  pane: ViewerFocusPane | null,
  targetRef: RefObject<HTMLElement | null>
): void {
  const request = useAppStoreKey('pendingEditorFocusRequest', (pendingEditorFocusRequest) =>
    pane &&
    matchesPendingEditorFocusRequest(pendingEditorFocusRequest, {
      fileId: pane.file.id,
      worktreeId: pane.file.worktreeId,
      viewStateId: pane.viewStateId
    })
      ? pendingEditorFocusRequest
      : null
  )
  const consumeEditorFocusRequest = appStoreActions.consumeEditorFocusRequest
  const autoFocusOwnerRef = useEditorAutoFocusOwnerRef()

  useEffect(() => {
    if (!request) {
      return
    }
    const active = document.activeElement
    // Why: a slow load must not pull focus back from wherever the user went after the open.
    const focusStayed =
      active === null || active === document.body || active === request.focusedAtOpen?.deref()
    if (autoFocusOwnerRef.current !== false && focusStayed && request.expiresAt > Date.now()) {
      targetRef.current?.focus({ preventScroll: true })
    }
    consumeEditorFocusRequest(request.token)
  }, [autoFocusOwnerRef, consumeEditorFocusRequest, request, targetRef])
}
