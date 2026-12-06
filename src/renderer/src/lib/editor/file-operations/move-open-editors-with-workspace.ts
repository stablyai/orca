import { useAppStore } from '@/store/index'
import {
  computeMovedPath,
  remapOpenEditorTabsForPathChange
} from './remap-open-editor-tabs-for-path-change'
import { editorMoveOwnerFromContext, isOpenFileOnMoveOwner } from './open-editor-move-owner'
import { flushClosingEditorBuffers } from '@/components/editor/save/flush/editor-pending-flush'
import {
  carryMovedMonacoViewStates,
  monacoViewStateKey
} from '@/components/editor/monaco/monaco-view-state-persistence'
import {
  getRepoIdFromWorktreeId,
  splitWorktreeIdForFilesystem
} from '../../../../../shared/worktree/id'
import { moveOpenEditorFileId } from '../../../../../shared/workspace-session/workspace-session-pane-ownership'
import { isFolderRepo } from '../../../../../shared/repository/repo-kind'
import {
  isPathInsideOrEqual,
  normalizeRuntimePathForLocalPlatform
} from '../../../../../shared/file-access/cross-platform-path'
import { getRendererAppPlatform } from '@/app-shell/platform/renderer-app-platform'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import {
  isRepoOnCatalogHost,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../../shared/execution-host/execution-host'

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
  const isLocal = (executionHostId ?? LOCAL_EXECUTION_HOST_ID) === LOCAL_EXECUTION_HOST_ID
  const repoId = getRepoIdFromWorktreeId(oldWorktreeId)
  // Main moves a folder project's edit tabs before it announces the move, but not a Git worktree's.
  const movedByMain =
    isLocal &&
    state.repos.some(
      (repo) => repo.id === repoId && isRepoOnCatalogHost(repo) && isFolderRepo(repo)
    )
  const movingFileIds = new Set(
    fromPath && toPath && fromPath !== toPath && isLocal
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
  const editIds = new Set(
    movedByMain
      ? state.openFiles
          .filter((file) => file.worktreeId === oldWorktreeId && file.mode === 'edit')
          .map((file) => file.id)
      : []
  )
  flushClosingEditorBuffers(state, new Set([...movingFileIds, ...editIds]))
  state.migrateWorktreeIdentity(oldWorktreeId, newWorktreeId)
  if (fromPath && toPath && (movingFileIds.size > 0 || editIds.size > 0)) {
    const { openFiles, unifiedTabsByWorktree } = useAppStore.getState()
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
    const rekeys = openFiles
      .filter((file) => editIds.has(file.id))
      .map((file) => {
        const newFilePath = movingFileIds.has(file.id)
          ? computeMovedPath(fromPath, toPath, file.filePath)
          : file.filePath
        return {
          oldFileId: file.id,
          newFileId: moveOpenEditorFileId(file.id, oldWorktreeId, newWorktreeId, () => newFilePath),
          oldFilePath: file.filePath,
          newFilePath,
          newRelativePath: file.relativePath === file.filePath ? newFilePath : file.relativePath
        }
      })
      .filter((rekey) => rekey.newFileId !== rekey.oldFileId)
    // A mark made while the folder was missing is about the old path; the renamed tab is checked again.
    for (const file of openFiles) {
      if (
        editIds.has(file.id) &&
        movingFileIds.has(file.id) &&
        file.externalMutation &&
        file.lastKnownDiskSignature !== undefined
      ) {
        state.setExternalMutation(file.id, null)
      }
    }
    const rekeyByOldId = new Map(rekeys.map((rekey) => [rekey.oldFileId, rekey]))
    carryMovedMonacoViewStates(
      (unifiedTabsByWorktree[newWorktreeId] ?? []).flatMap((tab) => {
        const rekey = rekeyByOldId.get(tab.entityId)
        if (!rekey) {
          return []
        }
        const from = monacoViewStateKey(
          { id: rekey.oldFileId, filePath: rekey.oldFilePath },
          tab.id
        )
        const to = monacoViewStateKey(
          { id: rekey.newFileId, filePath: rekey.newFilePath },
          rekeyByOldId.get(tab.id)?.newFileId ?? tab.id
        )
        return from === to ? [] : [{ from, to }]
      })
    )
    state.rekeyOpenFilesForPathChange({ rekeys, renamedByMain: true })
    editIds.forEach((id) => movingFileIds.delete(id))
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
