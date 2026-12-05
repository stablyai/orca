import { useAppStore } from '@/store'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { getIndexedRepoMap } from '@/store/repos/repository-catalog-index'
import {
  getSettingsFocusedExecutionHostId,
  getWorktreeExecutionHostId,
  normalizeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import './visible-worktrees'
import { computeVisibleWorktrees } from './compute-visible-worktrees'
import { buildVisibleWorktreeOptionsFromState } from './visible-worktree-options-from-state'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import { isDefaultBranchWorkspace } from '../../../../../../shared/worktree/visibility/workspace-kinds'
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

/** True when the default-branch preference alone decides whether this row is listed. */
export function isWorktreeListingDecidedByDefaultBranchHide(worktree: Worktree): boolean {
  const state = useAppStore.getState()
  const repoMap = getIndexedRepoMap(state.repos)
  if (!isDefaultBranchWorkspace(worktree, repoMap.get(worktree.repoId))) {
    return false
  }
  const options = buildVisibleWorktreeOptionsFromState(state, readRuntimeStatuses(), repoMap)
  const identity = getWorktreeHostIdentity(worktree)
  const listed = (hideDefaultBranchWorkspace: boolean): boolean =>
    computeVisibleWorktrees(selectWorktreesByRepo(state), [], {
      ...options,
      hideDefaultBranchWorkspace
    }).some((row) => getWorktreeHostIdentity(row) === identity)
  return listed(false) && !listed(true)
}
