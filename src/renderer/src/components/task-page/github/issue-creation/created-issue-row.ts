import { useAppStore } from '@/store/index'
import type { GitHubWorkItem } from '#shared/github/work-items/work-item-types'
import type { Repo } from '#shared/repository/repo-types'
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
