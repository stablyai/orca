/** The profile state of worktrees that moved out of a distro to other folders. */
import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import type { MovedFolder } from '../../../shared/wsl-move/moved-folder-path'
import { movedFolderPathMap } from './rekey-path-map'
import { rekeySavedState, type SavedStateRekey } from './saved-state-rekey'

/** Worktrees of these repos that moved to other folders; their projects keep their settings. */
export function rekeyMovedWorktrees(
  saved: PersistedState,
  scope: { repoIds: readonly string[]; folders: readonly MovedFolder[] }
): SavedStateRekey {
  return rekeySavedState(saved, { repoIds: scope.repoIds, folderWorkspaceIds: [] }, () =>
    movedFolderPathMap(scope.folders)
  )
}
