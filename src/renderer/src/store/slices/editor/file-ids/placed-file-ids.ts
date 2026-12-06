// A file's tab can sit in another workspace, which a window may show before or after the file's owner.

import { isOwnWorkspaceKey } from '@/lib/workspace/ownership/own-workspace-entries'
import { parseOwnedEditorFileId } from '../../../../../../shared/workspace-session/workspace-session-pane-ownership'
import type { AppState } from '../../../types'
import { editorPlacementIndex, firstOpenFileById } from '../tabs/workspace-editor-files'
import { runtimeOwnerKey } from './editor-file-ids'
import { rekeyOpenFilesPatch } from './rekey-open-files-action'

type Tabs = AppState['unifiedTabsByWorktree']

/** Whether a tab names the owner's file by this id; a teammate's viewed tab names only their own. */
export function tabNamesFile(tabs: Tabs, ownerId: string, fileId: string): boolean {
  const workspaces = editorPlacementIndex(tabs).workspacesByEntityId.get(fileId) ?? []
  return [...workspaces].some((key) => key === ownerId || isOwnWorkspaceKey(key))
}

/** Rekeys files open under their bare path that `tabs` name by owned id. */
export function placedFilesRekeyPatch(state: AppState, tabs: Tabs): Partial<AppState> {
  const rekeys = [...editorPlacementIndex(tabs).workspacesByEntityId.keys()].flatMap(
    (newFileId) => {
      const owned = parseOwnedEditorFileId(newFileId)
      const file = owned && firstOpenFileById(state.openFiles, owned.filePath)
      return file?.mode === 'edit' &&
        file.worktreeId === owned?.worktreeId &&
        owned.runtimeKey === 'local' &&
        runtimeOwnerKey(file.runtimeEnvironmentId) === null &&
        !firstOpenFileById(state.openFiles, newFileId) &&
        tabNamesFile(tabs, file.worktreeId, newFileId)
        ? [
            {
              oldFileId: file.id,
              newFileId,
              oldFilePath: file.filePath,
              newFilePath: file.filePath,
              newRelativePath: file.relativePath
            }
          ]
        : []
    }
  )
  const rekeyed = rekeys.length > 0 ? rekeyOpenFilesPatch(state, rekeys, undefined) : null
  return rekeyed?.ok ? rekeyed.patch : {}
}
