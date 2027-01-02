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
const QUERY_WORD_SEPARATOR = /\s+/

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
  const queryWords = trimmedQuery.split(QUERY_WORD_SEPARATOR)
  const searchWords = queryWords.map((word) => toComposedSearchQuery(foldSearchText(word)))
  const matches = projects.filter((project) => {
    const searchText = getJiraProjectPickerSearchText(project, includeSiteName)
    return searchWords.every((word) => includesComposedSearchText(searchText, word))
  })
  if (matches.length > 0) {
    return matches
  }
  const plainWords = queryWords.map((word) =>
    toComposedSearchQuery(foldSearchText(foldProjectLetters(word)))
  )
  return projects.filter((project) => {
    const key = foldProjectLetters(project.key)
    const name = foldProjectLetters(project.name)
    const siteName = foldProjectLetters(project.siteName ?? '')
    if (
      plainWords.every((word, index) => word.lower === searchWords[index].lower) &&
      key === project.key &&
      name === project.name &&
      siteName === (project.siteName ?? '')
    ) {
      return false
    }
    const searchText = getJiraProjectPickerSearchText(
      { ...project, key, name, siteName },
      includeSiteName
    )
    return plainWords.every((word) => includesComposedSearchText(searchText, word))
  })
}
