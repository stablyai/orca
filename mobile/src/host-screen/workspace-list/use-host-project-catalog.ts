import { useMemo } from 'react'
import { useKeptByKey } from '../../hooks/use-kept-by-key'
import { buildProjectSectionCatalog } from '../../worktree/project-sections/project-section-catalog'
import type { ProjectSectionCatalog } from '../../worktree/project-sections/project-section-catalog'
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
      view.projectOrderBy,
      unlistedHostIds
    )
    return unlistedHostIds?.length ? { ...catalog, unlistedHostIds } : catalog
  }, [
    servedProjectSections,
    desktopRepos,
    hostProjectGroups,
    view.filters.visibleHostIds,
    view.projectOrderBy,
    unlistedHostIds
  ])
}
