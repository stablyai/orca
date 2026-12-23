import type { AppState } from '@/store/types'
import type { OpenFile } from '@/store/slices/editor/types/open-file'

// "Don't Save" while the window closes: the text stays in it, so a close refused later loses nothing.
const droppedViewIds = new Set<string>()

export function isEditDroppedOnClose(fileId: string): boolean {
  return droppedViewIds.has(fileId)
}

/** Files a closing window must still ask about. */
export function filesWithUnsavedEdits(state: Pick<AppState, 'openFiles'>): OpenFile[] {
  return state.openFiles.filter((file) => file.isDirty && !droppedViewIds.has(file.id))
}

export function markEditsDropped(viewIds: readonly string[]): void {
  for (const viewId of viewIds) {
    droppedViewIds.add(viewId)
  }
}

/** Whether any edit was marked. */
export function unmarkDroppedEdits(): boolean {
  const marked = droppedViewIds.size > 0
  droppedViewIds.clear()
  return marked
}
