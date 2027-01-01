import type { RpcClient } from '../rpc/rpc-client-contract'

/** A person's Reconnect. Resume restarts a stale dial and the relay's backoff; focus dials a dormant host, which resume may skip. */
export function redialClient(client: RpcClient): void {
  client.notifyForeground('app-resume', 'manual-retry')
  if (client.getState() !== 'connected') {
    client.notifyForeground('focus')
  }
}

/** Retry for a failed or missing read: redial while the link is down, since the reconnect reads again by itself. */
export function connectionRetryAction(args: {
  hostId: string | undefined
  needsReconnect: boolean
  forceReconnect: (hostId: string) => unknown
  reload: () => void
}): () => void {
  const { hostId, needsReconnect, forceReconnect, reload } = args
  return needsReconnect && hostId ? () => void forceReconnect(hostId) : reload
}
