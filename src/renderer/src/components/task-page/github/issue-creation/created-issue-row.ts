import { appStoreActions } from '@/store/actions'
import { useAppStore } from '@/store/index'
import { parseGitHubIssueOrPRLink } from '#shared/github/repositories/links'
import type { GitHubWorkItem } from '#shared/github/work-items/work-item-types'
import type { Repo } from '#shared/repository/repo-types'
import type { TaskSourceContext } from '#shared/work-items/task-source-context'
import { sortWorkItemsByRecency } from '#shared/work-items/work-item-order'
import { getTaskPageRepoCacheRows } from '../../task-page-cache-selectors'
import { getTaskPageRepoCacheInput } from '../../task-page-source-context'

export function withCreatedIssueRow(
  rows: readonly GitHubWorkItem[],
  created: GitHubWorkItem
): GitHubWorkItem[] {
  return rows.some((row) => row.repoId === created.repoId && row.id === created.id)
    ? [...rows]
    : sortWorkItemsByRecency([created, ...rows], (row) => row)
}

/** False when the repo has no saved list for this query yet, so nothing was added. */
export function addCreatedIssueToSavedList(
  created: GitHubWorkItem,
  repo: Repo,
  limit: number,
  query: string
): boolean {
  const [{ cacheKey }] = getTaskPageRepoCacheRows([getTaskPageRepoCacheInput(repo)], limit, query)
  const entry = useAppStore.getState().workItemsCache[cacheKey]
  if (!entry?.data) {
    return false
  }
  // Why: counts as fetched now, as the skipped refresh would, so reopening Tasks doesn't refetch at once.
  const saved = { ...entry, data: withCreatedIssueRow(entry.data, created), fetchedAt: Date.now() }
  useAppStore.setState((s) => ({ workItemsCache: { ...s.workItemsCache, [cacheKey]: saved } }))
  return true
}

export function fillInCreatedIssue(
  created: GitHubWorkItem,
  full: Omit<GitHubWorkItem, 'repoId'>,
  sourceContext: TaskSourceContext | null | undefined
): void {
  appStoreActions.patchWorkItem(
    created.id,
    (row) => ({ ...full, ...row, author: full.author }),
    created.repoId,
    // Why: a project that switched its issue source can have another issue saved under this number.
    { sourceContext, ownerRepo: parseGitHubIssueOrPRLink(created.url)?.slug }
  )
}
