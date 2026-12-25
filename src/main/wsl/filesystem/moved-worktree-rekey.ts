/** The profile state of worktrees that moved out of a distro to other folders. */
import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import { movedFolderInDistro, type MovedFolder } from '../../../shared/wsl-move/moved-folder-path'
import { movedFolderPathMap } from './rekey-path-map'
import { bareWorktreeId, rekeySavedState, type SavedStateRekey } from './saved-state-rekey'

/** Worktrees of these repos that moved to other folders; their projects keep their settings. */
export function rekeyMovedWorktrees(
  saved: PersistedState,
  scope: { repoIds: readonly string[]; folders: readonly MovedFolder[] }
): SavedStateRekey {
  const { state, worktreeIds } = rekeySavedState(
    saved,
    { repoIds: scope.repoIds, folderWorkspaceIds: [] },
    () => movedFolderPathMap(scope.folders)
  )
  return {
    state: {
      ...state,
      workspaceSession: withMovedStartFolders(state.workspaceSession, worktreeIds, scope.folders)
    },
    worktreeIds
  }
}

/** A terminal tab may name its start folder as the distro does; left as is, it opens in the old one. */
function withMovedStartFolders(
  session: PersistedState['workspaceSession'],
  worktreeIds: ReadonlyMap<string, string>,
  folders: readonly MovedFolder[]
): PersistedState['workspaceSession'] {
  if (worktreeIds.size === 0) {
    return session
  }
  const moved = new Set(worktreeIds.values())
  const startIn = (cwd: string): string => {
    for (const folder of folders) {
      const mapped = movedFolderInDistro(cwd, folder)
      if (mapped !== null) {
        return mapped
      }
    }
    return cwd
  }
  return {
    ...session,
    tabsByWorktree: Object.fromEntries(
      Object.entries(session.tabsByWorktree).map(([owner, tabs]) => [
        owner,
        moved.has(bareWorktreeId(owner) ?? '')
          ? tabs.map((tab) =>
              tab.startupCwd ? { ...tab, startupCwd: startIn(tab.startupCwd) } : tab
            )
          : tabs
      ])
    )
  }
}
