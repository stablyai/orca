import { isClipboardTextByteLengthOverLimit } from '#shared/clipboard/clipboard-text'
import type { JiraProject } from '#shared/jira/jira-types'
import { foldSearchText } from '#shared/locale-lowercase-index'
import {
  includesComposedSearchText,
  NON_ASCII,
  toComposedSearchQuery
} from '#shared/quick-open/quick-open-path-search'
import { foldLatinAccents } from '#shared/text/latin-accent-folding'

const JIRA_PROJECT_PICKER_QUERY_MAX_BYTES = 2 * 1024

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

function foldProjectLetters(text: string): string {
  // A spacing accent would fold to a space and the ordinal in Nº to the o in North.
  return NON_ASCII.test(text)
    ? text.replace(/(?:(?=\p{Script=Latin})\p{Cased_Letter}\p{M}*)+/gu, foldLatinAccents)
    : text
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
  const matches = projects.filter((project) =>
    includesComposedSearchText(
      getJiraProjectPickerSearchText(project, includeSiteName),
      searchQuery
    )
  )
  if (matches.length > 0) {
    return matches
  }
  const plainQuery = toComposedSearchQuery(foldSearchText(foldProjectLetters(trimmedQuery)))
  return projects.filter((project) => {
    const key = foldProjectLetters(project.key)
    const name = foldProjectLetters(project.name)
    const siteName = foldProjectLetters(project.siteName ?? '')
    if (
      plainQuery.lower === searchQuery.lower &&
      key === project.key &&
      name === project.name &&
      siteName === (project.siteName ?? '')
    ) {
      return false
    }
    return includesComposedSearchText(
      getJiraProjectPickerSearchText({ ...project, key, name, siteName }, includeSiteName),
      plainQuery
    )
  })
}
