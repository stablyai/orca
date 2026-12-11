import { useAppStore } from '@/store'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { getIndexedRepoMap } from '@/store/repos/repository-catalog-index'
import {
  ALL_EXECUTION_HOSTS_SCOPE,
  getSettingsFocusedExecutionHostId,
  getWorktreeExecutionHostId,
  normalizeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import './visible-worktrees'
import { computeVisibleWorktrees } from './compute-visible-worktrees'
import { buildVisibleWorktreeOptionsFromState } from './visible-worktree-options-from-state'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import type { Worktree } from '../../../../../../shared/worktree/types'

/** Check filters without collapse/order elision; a known host must match so a visible twin cannot qualify another host. */
export function worktreePassesSidebarFilters(
  worktreeId: string,
  executionHostId?: ExecutionHostId
): boolean {
  const state = useAppStore.getState()
  const repoMap = getIndexedRepoMap(state.repos)
  const requestedHostId = executionHostId ? normalizeExecutionHostId(executionHostId) : null
  const defaultHostId = getSettingsFocusedExecutionHostId(state.settings)
  return computeVisibleWorktrees(
    selectWorktreesByRepo(state),
    [],
    buildVisibleWorktreeOptionsFromState(state, readRuntimeStatuses(), repoMap)
  ).some((worktree) => {
    if (worktree.id !== worktreeId) {
      return false
    }
    if (!requestedHostId) {
      return true
    }
    const hostId = getWorktreeExecutionHostId(worktree, repoMap.get(worktree.repoId), defaultHostId)
    return normalizeExecutionHostId(hostId) === requestedHostId
  })
}

/** The workspaces the sidebar lists with the project and host filters widened, every other filter kept.
 *  Lineage ancestors are not injected, so a parent shown only for its child's sake never qualifies. */
export function computeScopeWidenedVisibleWorktrees(): Worktree[] {
  const state = useAppStore.getState()
  return computeVisibleWorktrees(selectWorktreesByRepo(state), [], {
    ...buildVisibleWorktreeOptionsFromState(
      state,
      readRuntimeStatuses(),
      getIndexedRepoMap(state.repos)
    ),
    filterRepoIds: [],
    workspaceHostScope: ALL_EXECUTION_HOSTS_SCOPE,
    visibleWorkspaceHostIds: null,
    injectLineageAncestors: false
  })
}
