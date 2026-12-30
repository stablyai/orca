import type {
  GitConflictKind,
  GitConflictOperation,
  GitStatusEntry,
  GitStatusResult
} from '#shared/git/status/git-status-types'

type TrackedConflicts = Record<string, GitConflictKind>

/**
 * The conflict state after a status read. Main returns raw git status, so a conflict git no longer
 * reports is marked resolved locally here, for as long as its path stays changed.
 */
export function conflictsAfterStatus(
  status: Pick<GitStatusResult, 'entries' | 'conflictOperation' | 'didHitLimit'>,
  previousOperation: GitConflictOperation,
  previousTracked: TrackedConflicts | undefined
): { entries: GitStatusEntry[]; operation: GitConflictOperation; tracked: TrackedConflicts } {
  const tracked = { ...previousTracked }
  const unresolvedPaths = new Set<string>()
  for (const entry of status.entries) {
    if (entry.conflictStatus === 'unresolved' && entry.conflictKind) {
      unresolvedPaths.add(entry.path)
    }
  }
  const statusIsComplete = status.didHitLimit !== true
  // Why: a capped snapshot cannot prove that an omitted conflict operation ended.
  const operation =
    !statusIsComplete && status.conflictOperation === 'unknown'
      ? previousOperation
      : status.conflictOperation

  // Unknown operation with zero conflicts can mean abort; clear tracking instead of calling every path Resolved locally.
  if (
    statusIsComplete &&
    operation === 'unknown' &&
    previousOperation !== 'unknown' &&
    unresolvedPaths.size === 0
  ) {
    for (const path of Object.keys(tracked)) {
      delete tracked[path]
    }
  }

  const entries = status.entries.map((entry): GitStatusEntry => {
    if (entry.conflictStatus === 'unresolved') {
      return { ...entry, conflictStatusSource: 'git' }
    }
    if (!Object.hasOwn(tracked, entry.path)) {
      return entry
    }
    return {
      ...entry,
      conflictKind: tracked[entry.path],
      conflictStatus: 'resolved_locally',
      conflictStatusSource: 'session'
    }
  })

  if (statusIsComplete) {
    const visiblePaths = new Set(entries.map((entry) => entry.path))
    for (const path of Object.keys(tracked)) {
      if (!visiblePaths.has(path) && !unresolvedPaths.has(path)) {
        delete tracked[path]
      }
    }
  }
  return { entries, operation, tracked }
}
