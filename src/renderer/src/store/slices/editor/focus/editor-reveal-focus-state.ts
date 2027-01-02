import type { EditorSlice } from '../types/editor-slice'
import { revealInWindowShowingFile } from '../opening/open-in-window-showing-file'
import { createFrontEditorFocusRequest } from './editor-focus-reveal'
import type { AppStoreGet, AppStoreSet } from '../../../types'

export function createEditorRevealFocusState(
  set: AppStoreSet,
  get: AppStoreGet
): Pick<
  EditorSlice,
  | 'pendingEditorReveal'
  | 'setPendingEditorReveal'
  | 'pendingEditorFocusRequest'
  | 'consumeEditorFocusRequest'
  | 'requestFrontEditorFocus'
  | 'pendingMarkdownAnchor'
  | 'setPendingMarkdownAnchor'
  | 'consumePendingMarkdownAnchor'
> {
  return {
    pendingEditorReveal: null,
    setPendingEditorReveal: (reveal) => {
      set({ pendingEditorReveal: reveal })
      if (reveal) {
        revealInWindowShowingFile(get, reveal)
      }
    },
    pendingMarkdownAnchor: null,
    setPendingMarkdownAnchor: (pending) => set({ pendingMarkdownAnchor: pending }),
    consumePendingMarkdownAnchor: (pending) =>
      set((s) => (s.pendingMarkdownAnchor === pending ? { pendingMarkdownAnchor: null } : s)),
    pendingEditorFocusRequest: null,
    requestFrontEditorFocus: (worktreeId, tab) =>
      set((s) => ({
        pendingEditorFocusRequest: createFrontEditorFocusRequest(s.openFiles, worktreeId, tab)
      })),
    consumeEditorFocusRequest: (token) =>
      set((s) =>
        s.pendingEditorFocusRequest?.token === token ? { pendingEditorFocusRequest: null } : s
      )
  }
}
