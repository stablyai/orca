import { isClipboardTextByteLengthOverLimit } from '../../../../../../shared/clipboard/clipboard-text'
import type { JiraProject } from '../../../../../../shared/jira/jira-types'
import { foldSearchText } from '#shared/locale-lowercase-index'
import {
  includesComposedSearchText,
  toComposedSearchQuery
} from '../../../../../../shared/quick-open/quick-open-path-search'

export const JIRA_PROJECT_PICKER_QUERY_MAX_BYTES = 2 * 1024

function isJiraProjectPickerQueryTooLarge(
  query: string,
  maxBytes = JIRA_PROJECT_PICKER_QUERY_MAX_BYTES
): boolean {
  return isClipboardTextByteLengthOverLimit(query, maxBytes)
}

export function getJiraProjectPickerDisplayLabel(
  project: JiraProject,
  includeSiteName: boolean
): string {
  const projectLabel = `${project.name} (${project.key})`
  if (includeSiteName && project.siteName) {
    return `${project.siteName} · ${projectLabel}`
  }
  return projectLabel
}

function getJiraProjectPickerSearchText(project: JiraProject, includeSiteName: boolean): string {
  return foldSearchText(
    [
      getJiraProjectPickerDisplayLabel(project, includeSiteName),
      project.key,
      project.name,
      project.siteName ?? ''
    ].join(' ')
  )
}

export function filterJiraProjectPickerProjects({
  projects,
  query,
  includeSiteName
}: {
  projects: readonly JiraProject[]
  query: string
  includeSiteName: boolean
}): JiraProject[] {
  if (isJiraProjectPickerQueryTooLarge(query)) {
    return []
  }
  const trimmedQuery = query.trim()
  if (!trimmedQuery) {
    return [...projects]
  }
  const searchQuery = toComposedSearchQuery(foldSearchText(trimmedQuery))
  return projects.filter((project) =>
    includesComposedSearchText(
      getJiraProjectPickerSearchText(project, includeSiteName),
      searchQuery
    )
  )
}
