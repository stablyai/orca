import type { Query, QueryClient } from '@tanstack/react-query'
import type { HostQueryTarget } from '../../../query/host-query-key'
import { noteUserOpen } from '../../../query/user-open-intent'
import { reviewDiffOpenKey } from './mobile-diff-review-open-intent'

/** After a Retry or a write: a diff that failed (or fell back to `deleted`) is read again; a branch or commit diff's key would not change on its own. */
export function refetchFailedReviewDiffs(
  queryClient: QueryClient,
  hostId: string,
  target: HostQueryTarget
): void {
  const failed = {
    queryKey: ['orca', hostId, 'git.diff', target],
    type: 'active' as const,
    // A worktree diff is re-keyed by the rebuild's status read instead.
    predicate: (query: Query) => {
      const params = query.queryKey[4]
      const data: unknown = query.state.data
      const standIn =
        typeof data === 'object' && data !== null && 'kind' in data && data.kind === 'deleted'
      return (
        (query.state.status === 'error' || standIn) &&
        typeof params === 'object' &&
        params !== null &&
        'statusRevision' in params &&
        params.statusRevision === null
      )
    }
  }
  if (queryClient.getQueryCache().findAll(failed).length > 0) {
    noteUserOpen(reviewDiffOpenKey(target.worktree ?? ''))
    void queryClient.refetchQueries(failed)
  }
}
