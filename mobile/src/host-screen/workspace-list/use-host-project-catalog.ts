import { useMemo } from 'react'
import { useKeptByKey } from '../../hooks/use-kept-by-key'
import { buildProjectSectionCatalog } from '../../worktree/project-sections/project-section-catalog'
import type { ProjectSectionCatalog } from '../../worktree/project-sections/project-section-catalog'
import { withProjectGroupImages } from '../../worktree/project-sections/project-group-icons'
import type { HostScreenState } from '../use-host-screen-state'

/** The legacy list's Project catalog, naming the servers whose rows list under their own pairing. */
export function useHostProjectCatalog(state: HostScreenState): ProjectSectionCatalog {
  const {
    servedProjectSections,
    desktopRepos,
    hostProjectGroups,
    projectGroupImages,
    view,
    serverWorkspaces
  } = state
  const unlistedHostIds = useKeptByKey(
    serverWorkspaces.unlistedHostIds?.join('\n') ?? '',
    serverWorkspaces.unlistedHostIds
  )
  return useMemo(() => {
    const built = buildProjectSectionCatalog(
      servedProjectSections,
      desktopRepos,
      hostProjectGroups,
      view.filters.visibleHostIds,
      view.projectOrderBy
    )
    const catalog = {
      ...built,
      projectGroups: withProjectGroupImages(built.projectGroups, (key) =>
        projectGroupImages.get(key)
      )
    }
    return unlistedHostIds?.length ? { ...catalog, unlistedHostIds } : catalog
  }, [
    servedProjectSections,
    desktopRepos,
    hostProjectGroups,
    projectGroupImages,
    view.filters.visibleHostIds,
    view.projectOrderBy,
    unlistedHostIds
  ])
}
