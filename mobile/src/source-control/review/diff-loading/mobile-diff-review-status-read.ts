import type { QueryClient } from '@tanstack/react-query'
import { hostQueryOptions, readHostQueryLive } from '../../../query/host-query'
import type { HostQueryTarget } from '../../../query/host-query-key'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { gitStatusQuery, type GitStatusRead } from '../../changes/mobile-git-status-query'

/**
 * Review's build read of status when it holds no copy. An effect runs the build, so it is a regular
 * read that only a noted open may wake; a Retry's rebuild reads live, as the user's act (E9).
 */
export function readReviewBuildStatus(
  queryClient: QueryClient,
  host: { hostId: string; client: RpcClient },
  target: HostQueryTarget,
  retried: boolean
): Promise<GitStatusRead> {
  return retried
    ? readHostQueryLive(queryClient, gitStatusQuery, host, target, {}, { replace: true })
    : queryClient.fetchQuery(hostQueryOptions(gitStatusQuery, host.client, host.hostId, target, {}))
}
