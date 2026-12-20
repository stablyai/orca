import type { AppState } from '@/store/types'
import {
  isProjectWindow,
  isSingleWorkspaceWindow,
  isTabWindow
} from '@/lib/workspace/ownership/window-ownership-client'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { buildVisibleProjectOptionsFromState } from '../listing/visible-worktree-options-from-state'
import { resolveFolderFilterRepoIdsForReveal } from '../../../../../../shared/sidebar-list/folders/folder-workspace-project-filter'
import { resolveVisibleWorkspaceHostIds } from '../../../../../../shared/workspace-view/workspace-host-visibility'

export type ProjectFilterRevealState = {
  filterRepoIds: readonly string[]
  setFilterRepoIds: (repoIds: readonly string[]) => void
}

export function revealRepoInProjectFilter(state: ProjectFilterRevealState, repoId: string): void {
  // Why: an empty allow-list disables filtering, so adding one id would narrow the unfiltered view.
  if (state.filterRepoIds.length === 0 || state.filterRepoIds.includes(repoId)) {
    return
  }
  state.setFilterRepoIds([...state.filterRepoIds, repoId])
}

export function projectFilterForFolderReveal(
  state: AppState,
  projectGroupId: string | null,
  targetHostId: ExecutionHostId,
  options?: { revealHost?: boolean }
): string[] | null {
  if (
    !state.filterRepoIds?.length ||
    isProjectWindow() ||
    isSingleWorkspaceWindow() ||
    isTabWindow()
  ) {
    return null
  }
  const shown = resolveVisibleWorkspaceHostIds(
    state.visibleWorkspaceHostIds,
    state.workspaceHostScope
  )
  // Only an explicit sidebar reveal also expands the host filter.
  if (!options?.revealHost && shown && !shown.includes(targetHostId)) {
    return null
  }
  return resolveFolderFilterRepoIdsForReveal({
    projectGroupId,
    targetHostId,
    ...buildVisibleProjectOptionsFromState(state),
    repos: state.repos,
    projectGroups: state.projectGroups,
    visibleHostIds: shown ? new Set([...shown, targetHostId]) : null
  })
}
