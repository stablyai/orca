import type { Repo } from '../../../../../../shared/repository/repo-types'
import {
  getAutomationProjectGroups,
  type AutomationProjectGroup
} from '../../../automations/authoring/automation-project-groups'

/** One filter entry per project: the same repo on several hosts shares one key. */
export type SidebarProjectFilterOption = AutomationProjectGroup

export function buildSidebarProjectFilterOptions(
  repos: readonly Repo[]
): SidebarProjectFilterOption[] {
  return getAutomationProjectGroups(repos, '')
}

/** A project counts as selected when any of its host folders is in the filter. */
export function isSidebarProjectFilterOptionSelected(
  option: SidebarProjectFilterOption,
  filterRepoIds: readonly string[]
): boolean {
  return option.sources.some((source) => filterRepoIds.includes(source.id))
}

export function addSidebarProjectFilterOption(
  filterRepoIds: readonly string[],
  option: SidebarProjectFilterOption
): string[] {
  const next = [...filterRepoIds]
  for (const source of option.sources) {
    if (!next.includes(source.id)) {
      next.push(source.id)
    }
  }
  return next
}

export function removeSidebarProjectFilterOption(
  filterRepoIds: readonly string[],
  option: SidebarProjectFilterOption
): string[] {
  const removed = new Set(option.sources.map((source) => source.id))
  return filterRepoIds.filter((id) => !removed.has(id))
}
