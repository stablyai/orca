import { useMemo } from 'react'
import { filterProjectGroupsForGroupFilter } from '../../../../src/shared/workspace-view/project-group-filter'
import { useKeptByKey } from '../../hooks/use-kept-by-key'
import { buildProjectSectionCatalog } from '../../worktree/project-sections/project-section-catalog'
import type { ProjectSectionCatalog } from '../../worktree/workspace-list/workspace-list-sections'
import type { HostScreenState } from '../use-host-screen-state'

/** The legacy list's Project catalog, naming the servers whose rows list under their own pairing. */
export function useHostProjectCatalog(state: HostScreenState): ProjectSectionCatalog {
  const { servedProjectSections, desktopRepos, hostProjectGroups, view, serverWorkspaces } = state
  const unlistedHostIds = useKeptByKey(
    serverWorkspaces.unlistedHostIds?.join('\n') ?? '',
    serverWorkspaces.unlistedHostIds
  )
  return useMemo(() => {
    const catalog = buildProjectSectionCatalog(
      servedProjectSections,
      desktopRepos,
      hostProjectGroups,
      view.filters.visibleHostIds,
      view.projectOrderBy
    )
    const grouped = {
      ...catalog,
      projectGroups: filterProjectGroupsForGroupFilter(
        catalog.projectGroups,
        view.filters.filterProjectGroupIds
      )
    }
    return unlistedHostIds?.length ? { ...grouped, unlistedHostIds } : grouped
  }, [
    servedProjectSections,
    desktopRepos,
    hostProjectGroups,
    view.filters.visibleHostIds,
    view.filters.filterProjectGroupIds,
    view.projectOrderBy,
    unlistedHostIds
  ])
}
