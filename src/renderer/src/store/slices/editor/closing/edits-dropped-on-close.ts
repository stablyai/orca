import type { AppState } from '@/store/types'
import type { OpenFile } from '@/store/slices/editor/types/open-file'

// "Don't Save" while the window closes: the text stays in it, so a close refused later loses nothing.
const droppedViewIds = new Set<string>()

export function isEditDroppedOnClose(fileId: string): boolean {
  return droppedViewIds.has(fileId)
}

/** Files whose unsaved text the user has not given up. */
export function filesWithUnsavedEdits(state: Pick<AppState, 'openFiles'>): OpenFile[] {
  return state.openFiles.filter((file) => file.isDirty && !droppedViewIds.has(file.id))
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
