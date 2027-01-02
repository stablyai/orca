import type { AppState } from '@/store/types'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { editorBufferSiblingViewIds } from '@/store/slices/editor/buffers/editor-buffer-views'
import { hasEditorBytesDraftInViews } from '../buffers/editor-bytes-document-boxes'

// "Don't Save" while the window closes: the text stays in it, so a close refused later loses nothing.
const droppedViewIds = new Set<string>()

export function isEditDroppedOnClose(fileId: string): boolean {
  return droppedViewIds.has(fileId)
}

/** Whether a file has unsaved edits the user has not given up. */
export function hasUnsavedEdits(file: OpenFile): boolean {
  return file.isDirty && !droppedViewIds.has(file.id)
}

type LocalDraftState = Partial<
  Pick<AppState, 'editorDrafts' | 'editorBufferIdOf' | 'editorBufferViews'>
>

export function hasLocalBytes(
  { editorBufferIdOf, editorBufferViews }: LocalDraftState,
  fileId: string
): boolean {
  return hasEditorBytesDraftInViews(
    editorBufferIdOf && editorBufferViews
      ? editorBufferSiblingViewIds({ editorBufferIdOf, editorBufferViews }, fileId)
      : [fileId]
  )
}

export function hasLocalDraft(state: LocalDraftState, fileId: string): boolean {
  return state.editorDrafts?.[fileId] !== undefined || hasLocalBytes(state, fileId)
}

/** Whether this window itself holds unsaved text or bytes for the file (not only a host dirty flag). */
export function hasLocalUnsavedEdits(state: LocalDraftState, file: OpenFile): boolean {
  return hasUnsavedEdits(file) && hasLocalDraft(state, file.id)
}

/** Files whose unsaved edits the user has not given up. */
export function filesWithUnsavedEdits(state: Pick<AppState, 'openFiles'>): OpenFile[] {
  return state.openFiles.filter(hasUnsavedEdits)
}

export function markEditsDropped(viewIds: readonly string[]): void {
  for (const viewId of viewIds) {
    droppedViewIds.add(viewId)
  }
}

/** Whether any edit was marked; without ids, every mark goes. */
export function unmarkDroppedEdits(viewIds: readonly string[] = [...droppedViewIds]): boolean {
  let marked = false
  for (const viewId of viewIds) {
    marked = droppedViewIds.delete(viewId) || marked
  }
  return marked
}
