import { createContext, useEffect, useMemo, useState } from 'react'
import type { ProjectWindowScope } from '#shared/sidebar-list/project-window-scope'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { getWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import type { Repo } from '#shared/repository/repo-types'
import { isGitRepoKind } from '#shared/repository/repo-kind'
import type { WorktreeGroupBy } from '#shared/sidebar-list/row-types'
import type { SidebarProjectStatusFilter } from '#shared/sidebar-list/sidebar-feed-extras'
import {
  getProjectHeaderRevealTarget,
  type ProjectGroupingModel
} from '#shared/sidebar-list/sections/project-section-grouping'
import { getWorkspaceStatus } from '#shared/workspace/status/workspace-statuses'
import type { WorkspaceStatusDefinition, Worktree } from '#shared/worktree/types'
import { useAppStore } from '@/store'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { useContextWorkspaceStatuses } from '../../workspace-status/presentation/use-workspace-board-statuses'
import {
  createStatusCatalogObserver,
  readProjectStatusPreferences,
  setProjectStatusVisibility,
  useProjectStatusPreferences
} from './project-status-preferences'

export const ProjectStatusContext = createContext<{
  preferences: ReturnType<typeof readProjectStatusPreferences>
  projectKey: (repoId: string) => string
} | null>(null)

export function supportsProjectStatusFilter(scope?: ProjectWindowScope): boolean {
  return !scope || scope.kind === 'project'
}

export function createProjectStatusFilter(
  repoMap: Map<string, Repo>,
  grouping: ProjectGroupingModel,
  groupBy: WorktreeGroupBy,
  statusesForWorktree: (worktree: Worktree) => readonly WorkspaceStatusDefinition[],
  preferences = readProjectStatusPreferences()
): SidebarProjectStatusFilter | undefined {
  // Only project headers offer the controls to restore hidden rows.
  if (groupBy !== 'repo' || !preferences.size) {
    return undefined
  }
  return (worktree) => {
    const { key, repo } = getProjectHeaderRevealTarget(worktree.repoId, repoMap, grouping)
    if (!repo || !isGitRepoKind(repo)) {
      return true
    }
    return !preferences.get(key)?.has(getWorkspaceStatus(worktree, statusesForWorktree(worktree)))
  }
}

export function useProjectStatusFilter(
  repoMap: Map<string, Repo>,
  grouping: ProjectGroupingModel,
  groupBy: WorktreeGroupBy,
  currentWorktreeId: string | null,
  currentHostId: ExecutionHostId | null
) {
  const preferences = useProjectStatusPreferences()
  const { statusesForWorktree } = useContextWorkspaceStatuses([])
  const context = useMemo(
    () => ({
      preferences,
      projectKey: (id: string) => getProjectHeaderRevealTarget(id, repoMap, grouping).key
    }),
    [preferences, repoMap, grouping]
  )
  const hasPreferences = preferences.size > 0
  useEffect(() => {
    if (!hasPreferences) {
      return
    }
    // Observe cache clears even if React batches the replacement catalog into the same render.
    const observe = createStatusCatalogObserver(useAppStore.getState())
    return subscribeAppStoreKeys(
      [
        'persistedUIReady',
        'runtimeEnvironmentCatalogHydrated',
        'runtimeEnvironments',
        'workspaceStatuses',
        'hostWorkspaceStatuses'
      ],
      () => observe(useAppStore.getState())
    )
  }, [hasPreferences])
  const [reveal, setReveal] = useState<{
    target: Worktree
    statusId: string
    worktreeId: string | null
    hostId: ExecutionHostId | null
  } | null>(null)
  // An unrelated project or column change must not dismiss the active row.
  if (
    reveal &&
    (groupBy !== 'repo' ||
      reveal.worktreeId !== currentWorktreeId ||
      reveal.hostId !== currentHostId ||
      !preferences.get(context.projectKey(reveal.target.repoId))?.has(reveal.statusId))
  ) {
    setReveal(null)
  }
  const revealed = reveal?.target
  const projectStatusFilter = useMemo(() => {
    const filter = createProjectStatusFilter(
      repoMap,
      grouping,
      groupBy,
      statusesForWorktree,
      preferences
    )
    if (!filter || !revealed) {
      return filter
    }
    const identity = getWorktreeHostIdentity(revealed)
    return (row: Worktree) =>
      (row.workspaceStatus === revealed.workspaceStatus &&
        getWorktreeHostIdentity(row) === identity) ||
      filter(row)
  }, [repoMap, grouping, groupBy, statusesForWorktree, preferences, revealed])
  function revealProjectStatus(target: Worktree, mode: 'temporary' | 'persist'): void {
    const id = getWorkspaceStatus(target, statusesForWorktree(target))
    if (
      mode === 'persist' &&
      setProjectStatusVisibility(context.projectKey(target.repoId), { id, visible: true })
    ) {
      return
    }
    setReveal({ target, statusId: id, worktreeId: currentWorktreeId, hostId: currentHostId })
  }
  return { projectStatusFilter, revealProjectStatus, context }
}
