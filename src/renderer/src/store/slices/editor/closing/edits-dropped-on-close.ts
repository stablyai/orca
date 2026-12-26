import type { AppState } from '@/store/types'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { selectDetectedWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'

// "Don't Save" while the window closes: the text stays in it, so a close refused later loses nothing.
const droppedViewIds = new Set<string>()

export function isEditDroppedOnClose(fileId: string): boolean {
  return droppedViewIds.has(fileId)
}

/** Files a closing window must still ask about. A kept worktree's can't be saved, and the session brings their text back. */
export function filesToAskAboutOnClose(
  state: Pick<AppState, 'openFiles' | 'detectedWorktreesByRepo'>
): OpenFile[] {
  const files = filesWithUnsavedEdits(state)
  if (files.length === 0) {
    return files
  }
  const kept = new Set(
    Object.values(selectDetectedWorktreesByRepo(state)).flatMap(
      (listing) => listing.keptWorktreeIds ?? []
    )
  )
  return files.filter((file) => !kept.has(file.worktreeId))
}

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
