import type { QueryClient } from '@tanstack/react-query'
import type { HostQueryTarget } from '../../../query/host-query-key'

/** A diff that failed (or fell back to `deleted`) is read again; a branch or commit diff's key would not change on its own. */
export function refetchFailedReviewDiffs(
  queryClient: QueryClient,
  hostId: string,
  target: HostQueryTarget
): void {
  void queryClient.refetchQueries({
    queryKey: ['orca', hostId, 'git.diff', target],
    type: 'active',
    // A worktree diff is re-keyed by the rebuild's status read instead.
    predicate: (query) => {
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
  })
}
