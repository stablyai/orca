import type { AppState } from '@/store/types'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { useAppStore } from '@/store/index'
import { editorPlacementIndex } from '@/store/slices/editor/tabs/workspace-editor-files'
import { rewriteRecentlyClosedEditorTabs } from '@/store/slices/editor/closing/rewrite-recently-closed-editor-tabs'
import {
  editorMoveOwnerFromContext,
  isOpenFileOnMoveOwner
} from '@/lib/editor/file-operations/open-editor-move-owner'
import { getEditorFileOperationContext } from '@/lib/editor/file-operations/editor-file-operation-owner'
import type { FileExplorerOperationRoute } from '../navigation/file-explorer-operation-owner'
import { isPathEqualOrDescendant } from '../navigation/file-explorer-paths'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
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

/** Closes a deleted path's tabs, and drops its reopen records so Reopen Closed Tab cannot offer it. */
export function retireDeletedPathEditors(
  files: FileExplorerDeletionEditor[],
  closeFile: (fileId: string, opts?: { captureRecentlyClosed?: boolean }) => void,
  deletedPath: string,
  context: RuntimeFileOperationArgs
): void {
  const owner = editorMoveOwnerFromContext(context, context.worktreeId ?? undefined)
  for (const file of files) {
    const { unifiedTabsByWorktree, closeUnifiedTabs } = useAppStore.getState()
    const placements = editorPlacementIndex(unifiedTabsByWorktree)
    // closeFile closes one workspace's tab; a tab left in another would record the deleted file once it closes.
    if ((placements.workspacesByEntityId.get(file.id)?.size ?? 0) > 1) {
      closeUnifiedTabs([...(placements.tabIdsByEntityId.get(file.id) ?? [])], {
        captureRecentlyClosed: false
      })
    } else {
      closeFile(file.id, { captureRecentlyClosed: false })
    }
  }
  useAppStore.setState((state) =>
    rewriteRecentlyClosedEditorTabs(state, (snapshot) =>
      isPathEqualOrDescendant(snapshot.filePath, deletedPath) &&
      isOpenFileOnMoveOwner(state, snapshot, owner)
        ? null
        : snapshot
    )
  )
}

/** Saves edited tabs, then drains their autosaves so none can write the path back once it is deleted. */
export async function settleDeletionEditors(files: FileExplorerDeletionEditor[]): Promise<void> {
  // Quiescing alone would discard edits, and a failed save must stop the delete.
  await Promise.all(
    files.filter((file) => file.isDirty).map((file) => requestEditorFileSave({ fileId: file.id }))
  )
  await Promise.all(files.map((file) => requestEditorSaveQuiesce({ fileId: file.id })))
}
