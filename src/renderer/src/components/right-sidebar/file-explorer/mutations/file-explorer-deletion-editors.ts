import { editorPlacementIndex } from '@/store/slices/editor/tabs/workspace-editor-files'
import type { AppState } from '@/store/types'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { getEditorFileOperationContext } from '@/lib/editor/file-operations/editor-file-operation-owner'
import type { FileExplorerOperationRoute } from '../navigation/file-explorer-operation-owner'
import { isPathEqualOrDescendant } from '../navigation/file-explorer-paths'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import {
  requestEditorFileSave,
  requestEditorSaveQuiesce
} from '@/components/editor/autosave/editor-autosave'

export type FileExplorerDeletionEditor = Pick<
  OpenFile,
  | 'id'
  | 'filePath'
  | 'worktreeId'
  | 'isDirty'
  | 'runtimeEnvironmentId'
  | 'externalSshTargetId'
  | 'operationProvenance'
>

export function getFileExplorerDeletionEditors(
  state: AppState,
  openFiles: FileExplorerDeletionEditor[],
  deletedPath: string,
  route: FileExplorerOperationRoute
): FileExplorerDeletionEditor[] {
  return openFiles.filter((file) => {
    if (!isPathEqualOrDescendant(file.filePath, deletedPath)) {
      return false
    }
    try {
      const owner = getEditorFileOperationContext(state, file, null)
      // Identical paths on different hosts must not trigger another editor's save or close.
      return (
        runtimeTargetEnvironmentId(owner.target) === runtimeTargetEnvironmentId(route.target) &&
        owner.expectedExecutionHostId === route.expectedExecutionHostId &&
        owner.connectionId === route.connectionId
      )
    } catch {
      // Unverifiable editor ownership cannot authorize a save or close.
      return false
    }
  })
}

/** Saves edited tabs, then drains their autosaves so none can write the path back once it is deleted. */
export async function settleDeletionEditors(files: FileExplorerDeletionEditor[]): Promise<void> {
  // Quiescing alone would discard edits, and a failed save must stop the delete.
  await Promise.all(
    files.filter((file) => file.isDirty).map((file) => requestEditorFileSave({ fileId: file.id }))
  )
  await Promise.all(files.map((file) => requestEditorSaveQuiesce({ fileId: file.id })))
}

// A disk delete retires every placement of the same file, unlike closing one workspace's view.
export function closeDeletedEditors(
  state: AppState,
  files: FileExplorerDeletionEditor[],
  closeFile: (fileId: string) => void
): void {
  const placements = editorPlacementIndex(state.unifiedTabsByWorktree)
  const tabIds: string[] = []
  for (const { id } of files) {
    const owners = placements.workspacesByEntityId.get(id)
    if (owners && owners.size > 1) {
      tabIds.push(...(placements.tabIdsByEntityId.get(id) ?? []))
    } else {
      closeFile(id)
    }
  }
  if (tabIds.length) {
    state.closeUnifiedTabs(tabIds)
  }
}
