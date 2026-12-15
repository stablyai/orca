import { isClipboardTextByteLengthOverLimit } from '../../../../../shared/clipboard/clipboard-text'
import {
  includesComposedSearchText,
  toComposedSearchQuery
} from '../../../../../shared/quick-open/quick-open-path-search'
import type {
  GitHubProjectSettings,
  GitHubProjectSummary
} from '../../../../../shared/github/projects/project-types'
import { githubProjectIdentityKey } from '../../../../../shared/github/projects/project-identity'

export const GITHUB_PROJECT_PICKER_QUERY_MAX_BYTES = 2 * 1024

export function isGitHubProjectPickerQueryTooLarge(
  query: string,
  maxBytes = GITHUB_PROJECT_PICKER_QUERY_MAX_BYTES
): boolean {
  return isClipboardTextByteLengthOverLimit(query, maxBytes)
}

function getProjectKey(
  project: Pick<GitHubProjectSummary, 'ownerType' | 'owner' | 'number' | 'host'>
): string {
  return githubProjectIdentityKey(project)
}

export function filterGitHubProjectPickerProjects({
  projects,
  pinned,
  recent,
  query
}: {
  projects: readonly GitHubProjectSummary[]
  pinned: readonly GitHubProjectSettings['pinned'][number][]
  recent: readonly GitHubProjectSettings['recent'][number][]
  query: string
}): GitHubProjectSummary[] {
  if (isGitHubProjectPickerQueryTooLarge(query)) {
    return []
  }
  const trimmedQuery = query.trim()

  const pinnedKeys = new Set(pinned.map(getProjectKey))
  const recentKeys = new Set(recent.map(getProjectKey))
  const composedQuery = toComposedSearchQuery(trimmedQuery)

  return projects.filter((project) => {
    const key = getProjectKey(project)
    if (pinnedKeys.has(key) || recentKeys.has(key)) {
      return false
    }
    if (!trimmedQuery) {
      return true
    }
    return (
      includesComposedSearchText(project.title.toLowerCase(), composedQuery) ||
      includesComposedSearchText(project.owner.toLowerCase(), composedQuery) ||
      String(project.number).includes(composedQuery.lower)
    )
  })
}
