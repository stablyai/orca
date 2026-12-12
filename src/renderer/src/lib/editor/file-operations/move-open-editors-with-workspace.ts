import { useAppStore } from '@/store/index'
import {
  computeMovedPath,
  remapOpenEditorTabsForPathChange
} from './remap-open-editor-tabs-for-path-change'
import { editorMoveOwnerFromContext, isOpenFileOnMoveOwner } from './open-editor-move-owner'
import { flushClosingEditorBuffers } from '@/components/editor/save/flush/editor-pending-flush'
import { splitWorktreeIdForFilesystem } from '../../../../../shared/worktree/id'
import {
  isPathInsideOrEqual,
  normalizeRuntimePathForLocalPlatform
} from '../../../../../shared/file-access/cross-platform-path'
import { getRendererAppPlatform } from '@/app-shell/platform/renderer-app-platform'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'

export function migrateWorktreeIdentityWithOpenEditors(
  { oldWorktreeId, newWorktreeId }: { oldWorktreeId: string; newWorktreeId: string },
  executionHostId: string | undefined
): void {
  const state = useAppStore.getState()
  const fromPath = splitWorktreeIdForFilesystem(oldWorktreeId)?.worktreePath
  const toPath = splitWorktreeIdForFilesystem(newWorktreeId)?.worktreePath
  const localOwner = editorMoveOwnerFromContext(
    { target: { kind: 'local' }, expectedExecutionHostId: LOCAL_EXECUTION_HOST_ID },
    oldWorktreeId
  )
  const movingFileIds = new Set(
    fromPath &&
      toPath &&
      fromPath !== toPath &&
      (executionHostId ?? LOCAL_EXECUTION_HOST_ID) === LOCAL_EXECUTION_HOST_ID
      ? state.openFiles
          .filter(
            (file) =>
              file.worktreeId === oldWorktreeId &&
              isPathInsideOrEqual(fromPath, file.filePath) &&
              isOpenFileOnMoveOwner(state, file, localOwner)
          )
          .map((file) => file.id)
      : []
  )
  flushClosingEditorBuffers(state, movingFileIds)
  state.migrateWorktreeIdentity(oldWorktreeId, newWorktreeId)
  if (fromPath && toPath && movingFileIds.size > 0) {
    const { openFiles } = useAppStore.getState()
    const platform = getRendererAppPlatform()
    const viewKey = (file: OpenFile, path: string): string =>
      [
        file.worktreeId,
        file.runtimeEnvironmentId?.trim() || '',
        file.mode,
        file.mode === 'diff' ? file.diffSource : '',
        normalizeRuntimePathForLocalPlatform(path, platform)
      ].join('\0')
    const stayingKeys = new Set(
      openFiles.filter((f) => !movingFileIds.has(f.id)).map((f) => viewKey(f, f.filePath))
    )
    let skipped: OpenFile[]
    do {
      skipped = openFiles.filter(
        (f) =>
          movingFileIds.has(f.id) &&
          stayingKeys.has(viewKey(f, computeMovedPath(fromPath, toPath, f.filePath)))
      )
      for (const f of skipped) {
        movingFileIds.delete(f.id)
        stayingKeys.add(viewKey(f, f.filePath))
      }
    } while (skipped.length > 0)
    remapOpenEditorTabsForPathChange({
      fromPath,
      toPath,
      worktreePath: toPath,
      worktreeId: newWorktreeId,
      owner: localOwner,
      fileIds: movingFileIds
    })
  }
}
