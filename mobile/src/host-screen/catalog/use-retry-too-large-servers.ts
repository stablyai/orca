import { useEffect } from 'react'
import { MOBILE_RELAY_HOST_ROWS_TOO_LARGE_RUNTIME_CAPABILITY } from '../../../../src/shared/remote-runtime/relay/mobile-desktop-relay-contract'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { retryTooLargeServers } from './host-list-queries'

/**
 * Opening the host screen is the user asking for a server Home shows unavailable, so its next server read
 * asks the desktop to read once more any server it marked too large for one reply. Notices never do.
 */
export function useRetryTooLargeServers(
  client: RpcClient | null,
  hostCapabilities: readonly string[]
): void {
  const retries = hostCapabilities.includes(MOBILE_RELAY_HOST_ROWS_TOO_LARGE_RUNTIME_CAPABILITY)
  useEffect(() => {
    if (client && retries) {
      retryTooLargeServers(client)
    }
  }, [client, retries])
}
