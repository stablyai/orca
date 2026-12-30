import { useEffect } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { MOBILE_RELAY_HOST_ROWS_TOO_LARGE_RUNTIME_CAPABILITY } from '../../../../src/shared/remote-runtime/relay/mobile-desktop-relay-contract'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { hostScopeKey } from '../../query/host-query-key'
import { homeWslHostRowsQuery } from '../../home/home-wsl-host-queries'
import {
  hostServerWorkspacesQuery,
  retryTooLargeServers,
  tooLargeServers
} from './host-list-queries'

/**
 * Opening the host screen is the user asking for a server Home shows unavailable, so its next server read
 * asks the desktop to read once more any server it marked too large for one reply. Notices never do. A
 * known one is read at once, even while the screen's rows are fresh, and Home's line clears when it fits.
 */
export function useRetryTooLargeServers(
  client: RpcClient | null,
  hostId: string | undefined,
  hostCapabilities: readonly string[]
): void {
  const queryClient = useQueryClient()
  // A late status read flips this, so the open still retries once the desktop is known to take the flag.
  const retries = hostCapabilities.includes(MOBILE_RELAY_HOST_ROWS_TOO_LARGE_RUNTIME_CAPABILITY)
  useEffect(() => {
    if (!client || !hostId || !retries) {
      return
    }
    const marked = retryTooLargeServers(client)
    if (marked.length === 0) {
      return
    }
    void queryClient
      .refetchQueries(
        { queryKey: [...hostScopeKey(hostId), hostServerWorkspacesQuery.family] },
        { throwOnError: false }
      )
      .then(() => {
        const still = new Set(tooLargeServers(client))
        const fits = new Set<string>(marked.filter((serverId) => !still.has(serverId)))
        // Home reads a server's rows only after its notice, so one that fits again is read now.
        return fits.size === 0
          ? undefined
          : queryClient.invalidateQueries({
              predicate: ({ queryKey: [, , family, target] }) =>
                family === homeWslHostRowsQuery.family &&
                typeof target === 'object' &&
                target !== null &&
                'exec' in target &&
                typeof target.exec === 'string' &&
                fits.has(target.exec)
            })
      })
  }, [client, hostId, retries, queryClient])
}
