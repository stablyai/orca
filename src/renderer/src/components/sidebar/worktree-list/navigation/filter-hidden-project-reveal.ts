import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import {
  buildProjectGroupingIndex,
  getProjectGroupingForRepo,
  type ProjectGroupingModel
} from '../../../../../../shared/sidebar-list/sections/project-grouping-index'
import { ALL_EXECUTION_HOSTS_SCOPE } from '../../../../../../shared/execution-host/execution-host'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import { useAppStore } from '@/store'
import {
  computeVisibleWorktrees,
  getStructurallyListedProjectWorktrees
} from '../listing/compute-visible-worktrees'
import { buildVisibleWorktreeOptionsFromState } from '../listing/visible-worktree-options-from-state'

/** Prefer a workspace hidden only by project or host filters; fall back to a listable row. */
export function readFilterHiddenProjectRevealWorkspace(
  rowKey: string,
  sidebar: {
    repoMap: Map<string, Repo>
    projectGrouping: ProjectGroupingModel
    visibleWorktrees: readonly Worktree[]
    botListedWorktreeIdentities: ReadonlySet<string>
    worktrees: readonly Worktree[]
  }
): Worktree | null {
  const { repoMap, projectGrouping, visibleWorktrees, worktrees, botListedWorktreeIdentities } =
    sidebar
  const projectIndex = buildProjectGroupingIndex(projectGrouping)
  const matchesHeader = (worktree: Worktree) =>
    getProjectGroupingForRepo(worktree.repoId, repoMap, projectIndex).key === rowKey
  if (visibleWorktrees.some(matchesHeader)) {
    return null
  }
  const state = useAppStore.getState()
  const opts = buildVisibleWorktreeOptionsFromState(state, readRuntimeStatuses(), repoMap)
  const eligible = getStructurallyListedProjectWorktrees(worktrees, {
    repoMap,
    botListedWorktreeIdentities
  }).filter(
    (candidate) =>
      !candidate.isArchived &&
      matchesHeader(candidate) &&
      !opts.hiddenProjects.isRowHidden({ repoId: candidate.repoId, hostId: candidate.hostId })
  )
  if (eligible.length === 0) {
    return null
  }
  const scopeWidenedIdentities = new Set(
    computeVisibleWorktrees(selectWorktreesByRepo(state), [], {
      ...opts,
      filterRepoIds: [],
      workspaceHostScope: ALL_EXECUTION_HOSTS_SCOPE,
      visibleWorkspaceHostIds: null,
      injectLineageAncestors: false,
      botListedWorktreeIdentities
    }).map(getWorktreeHostIdentity)
  )
  return (
    eligible.find((candidate) => scopeWidenedIdentities.has(getWorktreeHostIdentity(candidate))) ??
    eligible[0]
  )
}
