import { useEffect, type RefObject } from 'react'
import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { PendingEditorFocusRequest } from '@/store/slices/editor/types/pending-editor-reveal'

/** Match viewStateId as well as file/workspace so exactly one split pane claims the focus handoff. */
export function matchesPendingEditorFocusRequest(
  request: PendingEditorFocusRequest | null | undefined,
  pane: { fileId: string; worktreeId: string | undefined; viewStateId: string | undefined }
): boolean {
  if (!request || pane.worktreeId === undefined || pane.viewStateId === undefined) {
    return false
  }
  return (
    request.fileId === pane.fileId &&
    request.worktreeId === pane.worktreeId &&
    request.viewStateId === pane.viewStateId
  )
}

/** An explicit view switch replaces the open's focus handoff; views that never claim it leave it pending. */
export function retirePendingEditorFocusRequest(fileId: string): void {
  const { pendingEditorFocusRequest, consumeEditorFocusRequest } = useAppStore.getState()
  if (pendingEditorFocusRequest?.fileId === fileId) {
    consumeEditorFocusRequest(pendingEditorFocusRequest.token)
  }
}

/**
 * Retires matching pending open focus requests on already-mounted editors so tokens cannot linger
 * and interfere with a later remount after expiry.
 */
export function useMountedEditorPendingFocus(params: {
  mounted: boolean
  fileId: string
  worktreeId: string | undefined
  viewStateId: string | undefined
  autoFocusOwnerRef: RefObject<boolean>
  focus: () => void
}): void {
  const { mounted, fileId, worktreeId, viewStateId, autoFocusOwnerRef, focus } = params
  const matchingRequest = useAppStoreKey('pendingEditorFocusRequest', (request) =>
    mounted && matchesPendingEditorFocusRequest(request, { fileId, worktreeId, viewStateId })
      ? request
      : null
  )
  const consumeEditorFocusRequest = appStoreActions.consumeEditorFocusRequest

  useEffect(() => {
    if (!matchingRequest) {
      return
    }
    consumeEditorFocusRequest(matchingRequest.token)
    if (autoFocusOwnerRef.current === false || matchingRequest.expiresAt <= Date.now()) {
      return
    }
    const active = typeof document !== 'undefined' ? document.activeElement : null
    const focusStayed =
      active === null ||
      active === document.body ||
      active === matchingRequest.focusedAtOpen?.deref()
    if (focusStayed) {
      focus()
    }
  }, [autoFocusOwnerRef, consumeEditorFocusRequest, focus, matchingRequest])
}

/** Invalidate any matching pending focus request when a pane loses focus ownership. */
export function useInvalidateEditorFocusOnOwnershipLoss(params: {
  isOwner: boolean
  fileId: string | undefined
  worktreeId: string | undefined
  viewStateId: string | null | undefined
}): void {
  const { isOwner, fileId, worktreeId, viewStateId } = params
  useEffect(() => {
    if (isOwner || !fileId || !worktreeId || !viewStateId) {
      return
    }
    const state = useAppStore.getState()
    const request = state.pendingEditorFocusRequest
    if (matchesPendingEditorFocusRequest(request, { fileId, worktreeId, viewStateId })) {
      state.consumeEditorFocusRequest(request!.token)
    }
  }, [fileId, isOwner, viewStateId, worktreeId])
}
