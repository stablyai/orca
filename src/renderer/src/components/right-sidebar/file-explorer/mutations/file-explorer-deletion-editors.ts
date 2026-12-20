import { statRuntimePath } from '@/runtime/files/metadata/runtime-file-metadata-client'
import { isConfirmedFileNotFoundError } from '../../../../../../shared/file-write/file-write-disk-precondition'
import type { AppState } from '@/store/types'
import { useAppStore } from '@/store/index'
import { updateClosedEditorLocations } from '@/store/slices/editor/closing/rewrite-recently-closed-editor-tabs'
import {
  editorPlacementIndex,
  openFileIndex
} from '@/store/slices/editor/tabs/workspace-editor-files'
import {
  afterPendingTab,
  afterPendingEntityTabs,
  hasPendingEntityTab,
  isTabClosePending
} from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import {
  editorMoveOwnerFromContext,
  isOpenFileOnMoveOwner
} from '@/lib/editor/file-operations/open-editor-move-owner'
import { followsWorkingFileMove } from '@/lib/editor/file-operations/remap-open-editor-tabs-for-path-change'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { hasPendingEditorBufferChange } from '@/components/editor/save/flush/editor-pending-flush'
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

/** Hide in place so Undo never has to reconstruct close order or resurrect evicted tabs. */
export function closeDeletedEditors(
  deletedPath: string,
  context: RuntimeFileOperationArgs,
  saved: readonly FileExplorerDeletionEditor[],
  canUndo: boolean
): () => void {
  const owner = editorMoveOwnerFromContext(context, context.worktreeId ?? undefined)
  const token = Symbol()
  let deleted = true
  const hide = (id?: string): void => {
    if (!deleted) {
      return
    }
    useAppStore.setState((state) =>
      updateClosedEditorLocations(state, (file) =>
        (!id || file.reopenId === id) &&
        !file.hiddenByDelete &&
        followsWorkingFileMove(file) &&
        isPathEqualOrDescendant(file.filePath, deletedPath) &&
        (!file.externalSshTargetId || file.externalSshTargetId === context.connectionId) &&
        isOpenFileOnMoveOwner(state, file, owner)
          ? { ...file, hiddenByDelete: token }
          : file
      )
    )
  }
  const retire = (file: FileExplorerDeletionEditor, verified: boolean): void => {
    const { id, filePath } = file
    const state = useAppStore.getState()
    const live = openFileIndex(state.openFiles).get(id)
    if (
      !deleted ||
      !live ||
      live.filePath !== filePath ||
      live.isDirty ||
      id in state.editorDrafts ||
      hasPendingEditorBufferChange(state, id) ||
      !isOpenFileOnMoveOwner(state, live, owner)
    ) {
      return
    }
    const placements = editorPlacementIndex(state.unifiedTabsByWorktree)
    const tabs = placements.tabIdsByEntityId.get(id) ?? []
    const shared = (placements.workspacesByEntityId.get(id)?.size ?? 0) > 1
    const workingFile = followsWorkingFileMove(live)
    if (hasPendingEntityTab(null, id)) {
      // One view can be closing while another opens in a different workspace.
      afterPendingEntityTabs(null, id, () => queueMicrotask(() => retire(file, verified)))
    } else if (!verified || live !== file) {
      // A writer can recreate the same path before the delete reply arrives.
      void statRuntimePath(context, filePath).catch((error: unknown) => {
        if (
          isConfirmedFileNotFoundError(error) &&
          openFileIndex(useAppStore.getState().openFiles).get(id) === live
        ) {
          retire(live, true)
        }
      })
      return
    } else if (shared && workingFile) {
      state.closeUnifiedTabs([...tabs])
    } else {
      state.closeFile(id, { captureRecentlyClosed: canUndo || !workingFile })
    }
    // A close already in flight can add its record after the file is gone.
    for (const tabId of tabs) {
      if (isTabClosePending(tabId)) {
        afterPendingTab(tabId, () => queueMicrotask(() => hide(id)))
      }
    }
  }
  const original = new Set(saved)
  const current = useAppStore.getState()
  getFileExplorerDeletionEditors(current, current.openFiles, deletedPath, context).forEach((file) =>
    retire(file, original.has(file))
  )
  hide()
  return () => {
    deleted = false
    useAppStore.setState((state) =>
      updateClosedEditorLocations(state, (file) => {
        if (file.hiddenByDelete !== token) {
          return file
        }
        const { hiddenByDelete: _hidden, ...rest } = file
        return rest
      })
    )
  }
}
