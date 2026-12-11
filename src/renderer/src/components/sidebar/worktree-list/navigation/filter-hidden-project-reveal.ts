import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { ProjectGroupingModel } from '../../../../../../shared/sidebar-list/sections/project-section-grouping'
import {
  indexHiddenProjects,
  type HiddenProjects
} from '../../../../../../shared/project/catalog/hidden-projects'
import { getSettingsFocusedExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import { useAppStore } from '@/store'
import { computeScopeWidenedVisibleWorktrees } from '../listing/worktree-filter-visibility'
import { getRepoIdsFromHeaderRowKey } from './reveal-ancestors'

/** The workspace whose filters must widen for a filter-hidden project header to render, picked to
 *  change the fewest filters: one only the project or host filters hide, else the project's lone
 *  workspace. Null when a project workspace already passes the filters (only collapsed ancestors
 *  hide it) or when no workspace qualifies. */
export function getFilterHiddenProjectRevealWorkspace(args: {
  rowKey: string
  repoMap: Map<string, Repo>
  projectGrouping: ProjectGroupingModel
  hiddenProjects: HiddenProjects
  visibleWorktrees: readonly Worktree[]
  worktrees: readonly Worktree[]
  /** The workspaces the sidebar lists with the project and host filters widened. */
  readScopeWidenedVisibleWorktrees: () => readonly Worktree[]
}): Worktree | null {
  const repoIds = getRepoIdsFromHeaderRowKey(args.rowKey, args.repoMap, args.projectGrouping)
  if (
    repoIds.length === 0 ||
    args.visibleWorktrees.some((worktree) => repoIds.includes(worktree.repoId))
  ) {
    return null
  }
  const eligible = args.worktrees.filter(
    (candidate) =>
      !candidate.isArchived &&
      repoIds.includes(candidate.repoId) &&
      !args.hiddenProjects.isRowHidden({ repoId: candidate.repoId, hostId: candidate.hostId })
  )
  if (eligible.length === 0) {
    return null
  }
  const scopeWidenedIdentities = new Set(
    args.readScopeWidenedVisibleWorktrees().map(getWorktreeHostIdentity)
  )
  return (
    eligible.find((candidate) => scopeWidenedIdentities.has(getWorktreeHostIdentity(candidate))) ??
    (eligible.length === 1 ? eligible[0] : null)
  )
}

/** Resolves the reveal workspace against the live store's hidden projects and filters. */
export function readFilterHiddenProjectRevealWorkspace(
  rowKey: string,
  sidebar: {
    repoMap: Map<string, Repo>
    projectGrouping: ProjectGroupingModel
    visibleWorktrees: readonly Worktree[]
    worktrees: readonly Worktree[]
  }
): Worktree | null {
  const state = useAppStore.getState()
  return getFilterHiddenProjectRevealWorkspace({
    rowKey,
    repoMap: sidebar.repoMap,
    projectGrouping: sidebar.projectGrouping,
    hiddenProjects: indexHiddenProjects(
      state.repos,
      getSettingsFocusedExecutionHostId(state.settings)
    ),
    visibleWorktrees: sidebar.visibleWorktrees,
    worktrees: sidebar.worktrees,
    readScopeWidenedVisibleWorktrees: computeScopeWidenedVisibleWorktrees
  })
}
