import { EDITOR_FOCUS_REQUEST_TTL_MS } from '../types/pending-editor-reveal'
import { takeNextEditorFocusRequestToken } from './editor-focus-reveal'
import type { EditorSlice } from '../types/editor-slice'
import type { AppStoreGet, AppStoreSet } from '../../../types'

export function createEditorRevealFocusState(
  set: AppStoreSet,
  _get: AppStoreGet
): Pick<
  EditorSlice,
  | 'pendingEditorReveal'
  | 'setPendingEditorReveal'
  | 'pendingEditorFocusRequest'
  | 'requestEditorFocus'
  | 'consumeEditorFocusRequest'
  | 'pendingMarkdownAnchor'
  | 'setPendingMarkdownAnchor'
  | 'consumePendingMarkdownAnchor'
> {
  return {
    pendingEditorReveal: null,
    setPendingEditorReveal: (reveal) => set({ pendingEditorReveal: reveal }),
    pendingMarkdownAnchor: null,
    setPendingMarkdownAnchor: (pending) => set({ pendingMarkdownAnchor: pending }),
    consumePendingMarkdownAnchor: (pending) =>
      set((s) => (s.pendingMarkdownAnchor === pending ? { pendingMarkdownAnchor: null } : s)),
    pendingEditorFocusRequest: null,
    requestEditorFocus: (fileId, worktreeId, viewStateId) => {
      const active = typeof document === 'undefined' ? null : document.activeElement
      set({
        pendingEditorFocusRequest: {
          fileId,
          worktreeId,
          viewStateId,
          focusedAtOpen: active ? new WeakRef(active) : null,
          expiresAt: Date.now() + EDITOR_FOCUS_REQUEST_TTL_MS,
          token: takeNextEditorFocusRequestToken()
        }
      })
    },
    consumeEditorFocusRequest: (token) =>
      set((s) =>
        s.pendingEditorFocusRequest?.token === token ? { pendingEditorFocusRequest: null } : s
      )
  }
}
