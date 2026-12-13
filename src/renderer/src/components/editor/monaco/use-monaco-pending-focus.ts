import { useEffect, type RefObject } from 'react'
import type { editor } from 'monaco-editor'
import { useAppStore } from '@/store/index'
import { matchesPendingEditorFocusRequest } from '../commands/pending-editor-focus-request'

/** Focus an already-mounted Monaco instance when an explicit focus handoff (e.g. double-click) arrives. */
export function useMonacoPendingFocus(args: {
  editorRef: RefObject<editor.IStandaloneCodeEditor | null>
  fileId: string
  worktreeId?: string
  viewStateId?: string
  passiveMirror?: boolean
}): void {
  const { editorRef, fileId, worktreeId, viewStateId, passiveMirror = false } = args
  const pendingFocusRequest = useAppStore((s) =>
    !passiveMirror &&
    matchesPendingEditorFocusRequest(s.pendingEditorFocusRequest, {
      fileId,
      worktreeId,
      viewStateId
    })
      ? s.pendingEditorFocusRequest
      : null
  )
  useEffect(() => {
    if (!pendingFocusRequest) {
      return
    }
    const instance = editorRef.current
    if (!instance) {
      return
    }
    if (pendingFocusRequest.expiresAt > Date.now()) {
      instance.focus()
    }
    useAppStore.getState().consumeEditorFocusRequest(pendingFocusRequest.token)
  }, [editorRef, pendingFocusRequest])
}

/** Consume any matching open focus handoff on mount and return whether Monaco should claim focus. */
export function resolveMonacoMountFocus(args: {
  fileId: string
  worktreeId?: string
  viewStateId?: string
  suppressForReveal: boolean
}): () => boolean {
  const focusRequest = useAppStore.getState().pendingEditorFocusRequest
  const matchesFocusRequest = Boolean(
    focusRequest &&
    matchesPendingEditorFocusRequest(focusRequest, {
      fileId: args.fileId,
      worktreeId: args.worktreeId,
      viewStateId: args.viewStateId
    })
  )
  const focusRequestExpiresAt = focusRequest && matchesFocusRequest ? focusRequest.expiresAt : null
  if (focusRequest && matchesFocusRequest) {
    useAppStore.getState().consumeEditorFocusRequest(focusRequest.token)
  }
  return () => {
    if (args.suppressForReveal) {
      return false
    }
    if (focusRequestExpiresAt !== null && focusRequestExpiresAt > Date.now()) {
      return true
    }
    const active = document.activeElement
    return !(active instanceof Element && active.closest('[data-orca-explorer-shell]'))
  }
}
