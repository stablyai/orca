import { useMemo } from 'react'
import { useAppStore } from '@/store/index'
import { getIndexedRepoMap } from '@/store/repos/repository-catalog-index'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import type { ProjectWindowScope } from '../../../../../../shared/sidebar-list/project-window-scope'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { computeVisibleWorktrees } from './compute-visible-worktrees'
import { buildVisibleWorktreeOptionsFromState } from './visible-worktree-options-from-state'
import {
  getVisibleWorkspaceHostIdSet,
  worktreeMatchesVisibleHost
} from './visible-worktree-host-scope'

const NO_WORKTREES: readonly Worktree[] = []

/** Workspaces only "Hide sleeping" removes; every other sidebar filter still applies. */
function selectHiddenSleepingWorktrees(
  visibleWorktrees: readonly Worktree[],
  worktreesByRepo: Record<string, Worktree[]>
): readonly Worktree[] {
  const state = useAppStore.getState()
  const repoMap = getIndexedRepoMap(state.repos)
  const options = buildVisibleWorktreeOptionsFromState(state, readRuntimeStatuses(), repoMap)
  const visibleHostIds = getVisibleWorkspaceHostIdSet(state)
  const shownKeys = new Set(visibleWorktrees.map(getWorktreeHostIdentity))
  const hidden = computeVisibleWorktrees(worktreesByRepo, [], {
    ...options,
    showSleepingWorkspaces: true
  }).filter(
    (worktree) =>
      !worktree.isArchived &&
      !shownKeys.has(getWorktreeHostIdentity(worktree)) &&
      worktreeMatchesVisibleHost(worktree, visibleHostIds, repoMap, options.defaultHostId)
  )
  return hidden.length === 0
    ? NO_WORKTREES
    : hidden.sort((a, b) => b.lastActivityAt - a.lastActivityAt)
}

export function useHiddenSleepingWorktrees(
  visibleWorktrees: readonly Worktree[],
  projectWindowScope: ProjectWindowScope | undefined
): readonly Worktree[] {
  const showSleepingWorkspaces = useAppStore((s) => s.showSleepingWorkspaces)
  const worktreesByRepo = useAppStore(selectWorktreesByRepo)
  // Why no activity subscription: sleep and wake both move a row in or out of visibleWorktrees.
  // Why main window only: scoped windows list a subset this filter pass does not know about.
  return useMemo(
    () =>
      showSleepingWorkspaces || projectWindowScope
        ? NO_WORKTREES
        : selectHiddenSleepingWorktrees(visibleWorktrees, worktreesByRepo),
    [showSleepingWorkspaces, projectWindowScope, visibleWorktrees, worktreesByRepo]
  )
}
