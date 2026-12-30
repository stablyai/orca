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
