import type { NestedRepositoryStatusEntry } from '../../../../../../shared/git/status/nested-repository-status-types'
import { getDiscardAllPaths } from '../../../../../../shared/source-control/listing/source-control-discard-all-sequence'
import {
  shortBranchName,
  type NestedRepository,
  type NestedRepositoryGroup
} from './nested-repository-scan'

/** Group each repository's status for the panel; the file filter never changes the header counts. */
export function buildNestedRepositoryGroups({
  repositories,
  statuses,
  normalizedFilter
}: {
  repositories: readonly NestedRepository[]
  statuses: Readonly<Record<string, NestedRepositoryStatusEntry>>
  normalizedFilter: string
}): NestedRepositoryGroup[] {
  const result: NestedRepositoryGroup[] = []
  for (const repository of repositories) {
    const entry = statuses[repository.path]
    const allEntries = entry?.status?.entries ?? []
    const entries = normalizedFilter
      ? allEntries.filter((candidate) =>
          `${repository.relativePath}/${candidate.path}`.toLowerCase().includes(normalizedFilter)
        )
      : allEntries
    const repositoryError = entry?.error ?? entry?.status?.readError ?? null
    if (entries.length === 0 && !(repositoryError !== null && !normalizedFilter)) {
      continue
    }
    const stagedCount = allEntries.filter((candidate) => candidate.area === 'staged').length
    result.push({
      repository,
      entries,
      stagedCount,
      pendingCount: allEntries.length - stagedCount,
      discardableCount: new Set([
        ...getDiscardAllPaths(allEntries, 'staged'),
        ...getDiscardAllPaths(allEntries, 'unstaged')
      ]).size,
      branch: shortBranchName(entry?.status?.branch),
      error: repositoryError,
      didHitLimit: entry?.status?.didHitLimit === true
    })
  }
  return result
}
