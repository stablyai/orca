import { replaceRecordEntries } from '@/store/record-transitions/keyed-record-transitions'
import { editorPlacementIndex } from '../tabs/workspace-editor-files'
import type { EditorGet, EditorSet } from '../types/editor-set-get'
import type { EditorSlice } from '../types/editor-slice'
import type { EditorViewMode } from '../types/open-file'

export function createEditorRevealFocusState(
  set: EditorSet,
  _get: EditorGet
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
    setPendingEditorReveal: (reveal) =>
      set((s) => {
        if (!reveal?.fileId || s.editorViewMode[reveal.fileId] !== 'changes') {
          return { pendingEditorReveal: reveal }
        }
        const { fileId, viewStateId } = reveal
        if (viewStateId !== undefined) {
          const tab = editorPlacementIndex(s.unifiedTabsByWorktree).tabById.get(viewStateId)
          if (tab?.contentType !== 'editor' || tab.entityId !== fileId) {
            return { pendingEditorReveal: reveal }
          }
        }
        // Why: source reveals can only be applied in Edit.
        return {
          pendingEditorReveal: reveal,
          editorViewMode: replaceRecordEntries<EditorViewMode>(s.editorViewMode, [[fileId, null]])
        }
      }),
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
