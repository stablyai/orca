import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { getRepoHostIdentityForParts } from '#shared/repository/repo-host-identity'
import { selectKnownWorktreeById } from '../../workspaces/selection/known-worktree-selection'
import type { AppState } from '../../types'

export const rightSidebarWidthKeys = [
  'activeView',
  'rightSidebarOpenBeforeBots',
  'activeWorktreeId',
  'activeWorkspaceExecutionHostId',
  'repos',
  'projectGroups',
  'folderWorkspaces',
  'worktreesByRepo',
  'detectedWorktreesByRepo',
  'floatingWorkspacePath',
  'rightSidebarWidthByProject',
  'rightSidebarWidth'
] as const

type WidthState = Pick<AppState, (typeof rightSidebarWidthKeys)[number]>

/** The workspace owns the panel, even while the sidebar highlights another repository. */
export function rightSidebarProjectKey(state: WidthState): string | null {
  if (state.activeView !== 'terminal' || state.rightSidebarOpenBeforeBots !== null) {
    return null
  }
  const tree = selectKnownWorktreeById(state, state.activeWorktreeId)
  return tree
    ? getRepoHostIdentityForParts(
        tree.repoId,
        state.activeWorkspaceExecutionHostId ?? tree.hostId ?? LOCAL_EXECUTION_HOST_ID
      )
    : null
}

export function selectRightSidebarWidth(state: WidthState): number {
  const key = rightSidebarProjectKey(state)
  return key
    ? (state.rightSidebarWidthByProject[key] ?? state.rightSidebarWidth)
    : state.rightSidebarWidth
}
