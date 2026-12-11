import { useMemo } from 'react'
import {
  ALL_EXECUTION_HOSTS_SCOPE,
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId,
  type ExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import { getHostContextLabel } from '../../../../src/shared/worktree/row-display/host-context-labels'
import { repoIconFeedKey } from '../../../../src/shared/sidebar-list/catalog/repo-icon-data-urls-contract'
import type { DesktopSidebarFacts } from '../../../../src/shared/sidebar-list/feed-facts/desktop-sidebar-facts'
import type { SidebarFeedView } from '../../../../src/shared/sidebar-list/feed/sidebar-feed-rows'
import type { ProjectOrderBy } from '../../../../src/shared/ui-chrome/ui-chrome-types'
import type { MobileViewState } from '../../worktree/workspace-list/workspace-view-settings'
import { EMPTY_COLLAPSED_GROUPS } from '../../worktree/workspace-list/workspace-list-search'
import type { SectionRepo } from '../../worktree/workspace-list/workspace-list-types'

export function useHostFeedRepoMap(
  repos: readonly SectionRepo[],
  desktopRepos: readonly SectionRepo[],
  iconIds: ReadonlyMap<string, string> | undefined,
  iconDataUrls: ReadonlyMap<string, string | null>
): Map<string, SectionRepo> {
  return useMemo(() => {
    // The desktop's repo.list carries uploads that the served catalog withholds.
    const hostIcons = new Map(desktopRepos.map((repo) => [repoIconFeedKey(repo), repo.repoIcon]))
    return new Map(
      repos.map((repo) => {
        const key = repoIconFeedKey(repo)
        const iconId = iconIds?.get(key)
        const dataUrl = iconId ? iconDataUrls.get(iconId) : undefined
        const repoIcon = dataUrl
          ? { type: 'image', src: dataUrl }
          : (repo.repoIcon ?? hostIcons.get(key))
        return [repo.id, { ...repo, repoIcon }]
      })
    )
  }, [repos, desktopRepos, iconIds, iconDataUrls])
}

// Mirror desktop UI/settings into the shared sidebar builder; resolved all-host scope matches desktop legacy scope.
export function buildHostFeedView(args: {
  view: MobileViewState
  projectOrderBy: ProjectOrderBy
  desktop: DesktopSidebarFacts | null
  hostPlatform: NodeJS.Platform | null
  ignoreCollapsed?: boolean
}): SidebarFeedView {
  const { view, desktop, hostPlatform, ignoreCollapsed } = args
  const hostLabelOverrides = new Map<ExecutionHostId, string>(
    Object.entries(desktop?.hostLabels ?? {}).flatMap(([hostId, label]) => {
      const id = normalizeExecutionHostId(hostId)
      return id ? [[id, label] as const] : []
    })
  )
  return {
    groupBy: view.groupBy,
    sortBy: view.sortBy,
    projectOrderBy: args.projectOrderBy,
    collapsedGroups: ignoreCollapsed ? EMPTY_COLLAPSED_GROUPS : new Set(view.collapsedGroups),
    filters: view.filters,
    workspaceHostScope: ALL_EXECUTION_HOSTS_SCOPE,
    visibleWorkspaceHostIds: view.filters.visibleHostIds,
    workspaceStatuses: view.workspaceStatuses,
    pinnedDisplayPolicy: desktop?.showPinnedInGroups ? 'duplicate-in-groups' : 'single-location',
    pinDefaultBranchToProject: view.pinDefaultBranchToProject,
    defaultHostId: normalizeExecutionHostId(desktop?.focusedHostId) ?? LOCAL_EXECUTION_HOST_ID,
    hostLabelOverrides,
    // Null platform names no OS ("This computer"); the phone's own never stands in for it.
    localHostLabel: getHostContextLabel(LOCAL_EXECUTION_HOST_ID, { hostPlatform })
  }
}
