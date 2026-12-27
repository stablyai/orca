// The saved rows of workspaces the host doesn't list: a move leaves them in this computer's copy.
import type { OrcadMigrationDormantStatePayload } from '../../../../shared/orcad-migration/orcad-migration-manifest'
import { filterWorkspaceRows } from '../../../../shared/workspace-session/workspace-session-stranded-partition-adoption'
import { splitWorktreeIdForFilesystem } from '../../../../shared/worktree/id'
import { getPersistedWorktreeOwnerId } from '../../restoring-sessions/session-worktree-ownership'

export function isWslMoveWorktreeAt(key: string, paths: ReadonlySet<string>): boolean {
  const worktreeId = getPersistedWorktreeOwnerId(key)
  const path = worktreeId ? splitWorktreeIdForFilesystem(worktreeId)?.worktreePath : undefined
  return path !== undefined && paths.has(path)
}

export function withoutWslMoveWorkspacesAt(
  state: OrcadMigrationDormantStatePayload,
  paths: ReadonlySet<string>
): OrcadMigrationDormantStatePayload {
  if (paths.size === 0) {
    return state
  }
  const moves = (key: string): boolean => !isWslMoveWorktreeAt(key, paths)
  const workspaceSession =
    state.workspaceSession && filterWorkspaceRows(state.workspaceSession, moves)
  const layouts = workspaceSession?.terminalLayoutsByTabId ?? {}
  return {
    ...state,
    worktreeMeta: state.worktreeMeta.filter((row) => moves(row.worktreeId)),
    worktreeLineage: state.worktreeLineage.filter((row) => moves(row.worktreeId)),
    workspaceLineage: state.workspaceLineage.filter((row) => moves(row.childWorkspaceKey)),
    ...(workspaceSession ? { workspaceSession } : {}),
    ...(state.terminalScrollbackSnapshots
      ? {
          terminalScrollbackSnapshots: state.terminalScrollbackSnapshots.filter((snapshot) =>
            Object.hasOwn(layouts, snapshot.tabId)
          )
        }
      : {})
  }
}
