import { PR_BATCH_SIZE } from '../../client/lookup/pull-request-sidebar-batch'
import type { PRRefreshQueueEntry } from './pr-refresh-queue'

function isAutomaticRowRead(entry: PRRefreshQueueEntry): boolean {
  return (
    entry.reason === 'visible' && !entry.hosted && !entry.watch && !entry.bypassBackgroundBudget
  )
}

/** `next` and the other due rows of its repository that one request can read with it. Each still
 *  takes its own place in the background budget, so grouping never adds reads. */
export function rowsToReadTogether(
  next: PRRefreshQueueEntry,
  ordered: readonly PRRefreshQueueEntry[],
  remainingBudget: number
): PRRefreshQueueEntry[] {
  if (!isAutomaticRowRead(next)) {
    return [next]
  }
  const { repoPath, connectionId, localGitOptions } = next.candidate
  const now = Date.now()
  const others = ordered.filter(
    (entry) =>
      entry !== next &&
      entry.dueAt <= now &&
      isAutomaticRowRead(entry) &&
      entry.candidate.repoPath === repoPath &&
      (entry.candidate.connectionId ?? null) === (connectionId ?? null) &&
      entry.candidate.localGitOptions?.wslDistro === localGitOptions?.wslDistro
  )
  return [next, ...others].slice(0, Math.max(1, Math.min(PR_BATCH_SIZE, remainingBudget)))
}
