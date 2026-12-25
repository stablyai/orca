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
    consumeEditorFocusRequest: (token) =>
      set((s) =>
        s.pendingEditorFocusRequest?.token === token ? { pendingEditorFocusRequest: null } : s
      )
  }
}
