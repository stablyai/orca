import type { ProjectGroup } from '../../../../src/shared/project/groups/project-group-types'
import type { ServedProjectSections } from '../../../../src/shared/sidebar-list/catalog/project-section-catalog-schema'
import {
  orderedProjectGroupFilterRows,
  UNGROUPED_PROJECT_GROUP_FILTER_ID,
  type ProjectGroupFilterRow
} from '../../../../src/shared/workspace-view/project-group-filter'
import type { HostSidebarFeed } from '../sidebar-feed/use-host-sidebar-feed'
import type { HostScreenState } from '../use-host-screen-state'

/** Same catalog order as the list: feed catalog when present, else the project-sections query. */
export function resolvePhoneProjectCatalog(
  state: HostScreenState,
  feed: HostSidebarFeed | null | undefined
): ServedProjectSections | null {
  const domains = feed?.kind === 'ready' ? feed.domains : null
  return domains?.projectCatalog ?? state.servedProjectSections
}

function phoneNamedProjectGroups(
  state: HostScreenState,
  catalog: ServedProjectSections | null
): readonly ProjectGroup[] {
  const servedRepos = catalog?.repos ?? []
  const readable =
    (catalog?.projectGroups?.length ?? 0) > 0 ||
    servedRepos.some((repo) => repo.projectGroupId !== undefined)
  if (!readable) {
    return []
  }
  // An explicit empty list means no named groups; only fall back when the field is absent.
  return catalog?.projectGroups ?? state.hostProjectGroups
}

export function phoneGroupChoices(
  state: HostScreenState,
  catalog: ServedProjectSections | null = state.servedProjectSections
): {
  rows: ProjectGroupFilterRow[]
  includeUngrouped: boolean
} {
  const groups = phoneNamedProjectGroups(state, catalog)
  const repos = catalog?.repos ?? state.desktopRepos
  return {
    rows: orderedProjectGroupFilterRows(groups),
    includeUngrouped: groups.length > 0 && repos.some((repo) => repo.projectGroupId === null)
  }
}

/** Named groups only. An older host keeps the desktop's filter and hides this row. */
export function phoneGroupFilterContext(
  state: HostScreenState,
  catalog: ServedProjectSections | null = state.servedProjectSections
): {
  groupChoiceCount: number
  hasGroupFilter: boolean
} {
  const { rows, includeUngrouped } = phoneGroupChoices(state, catalog)
  const choiceCount = rows.length === 0 ? 0 : rows.length + (includeUngrouped ? 1 : 0)
  return {
    groupChoiceCount: choiceCount,
    hasGroupFilter: choiceCount > 0 && (state.view.filters.filterProjectGroupIds?.length ?? 0) > 0
  }
}

export function phoneKnownGroupIds(
  state: HostScreenState,
  catalog: ServedProjectSections | null = state.servedProjectSections
): string[] {
  const { rows, includeUngrouped } = phoneGroupChoices(state, catalog)
  const ids = rows.map((row) => row.id)
  if (includeUngrouped) {
    ids.push(UNGROUPED_PROJECT_GROUP_FILTER_ID)
  }
  return ids
}
