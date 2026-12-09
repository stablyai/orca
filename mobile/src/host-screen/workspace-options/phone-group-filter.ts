import type { ProjectGroup } from '../../../../src/shared/project/groups/project-group-types'
import {
  orderedProjectGroupFilterRows,
  UNGROUPED_PROJECT_GROUP_FILTER_ID,
  type ProjectGroupFilterRow
} from '../../../../src/shared/workspace-view/project-group-filter'
import type { HostScreenState } from '../use-host-screen-state'

function phoneNamedProjectGroups(state: HostScreenState): readonly ProjectGroup[] {
  const served = state.servedProjectSections
  const servedRepos = served?.repos ?? []
  const readable =
    (served?.projectGroups?.length ?? 0) > 0 ||
    servedRepos.some((repo) => repo.projectGroupId !== undefined)
  if (!readable) {
    return []
  }
  return served?.projectGroups && served.projectGroups.length > 0
    ? served.projectGroups
    : state.hostProjectGroups
}

export function phoneGroupChoices(state: HostScreenState): {
  rows: ProjectGroupFilterRow[]
  includeUngrouped: boolean
} {
  const groups = phoneNamedProjectGroups(state)
  const repos = state.servedProjectSections?.repos ?? state.desktopRepos
  return {
    rows: orderedProjectGroupFilterRows(groups),
    includeUngrouped: groups.length > 0 && repos.some((repo) => repo.projectGroupId === null)
  }
}

/** Named groups only. An older host keeps the desktop's filter and hides this row. */
export function phoneGroupFilterContext(state: HostScreenState): {
  groupChoiceCount: number
  hasGroupFilter: boolean
} {
  const { rows, includeUngrouped } = phoneGroupChoices(state)
  const choiceCount = rows.length === 0 ? 0 : rows.length + (includeUngrouped ? 1 : 0)
  return {
    groupChoiceCount: choiceCount,
    hasGroupFilter: choiceCount > 0 && state.view.filters.filterProjectGroupIds.length > 0
  }
}

export function phoneKnownGroupIds(state: HostScreenState): string[] {
  const { rows, includeUngrouped } = phoneGroupChoices(state)
  const ids = rows.map((row) => row.id)
  if (includeUngrouped) {
    ids.push(UNGROUPED_PROJECT_GROUP_FILTER_ID)
  }
  return ids
}
