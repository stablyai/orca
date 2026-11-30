import type { HostEndpoint } from '../../host-catalog/host-endpoints'
import type { RpcClient } from '../rpc/rpc-client-contract'
import { directProbeTimeoutMsForEndpoint } from '../relay/mobile-direct-return-probe'
import { openAuthenticatedDirectEndpoint } from '../relay/mobile-direct-endpoint-probe'

/** A LAN dial on the wrong network should fail fast; off-LAN routes get a little longer. */
export function hostEndpointProbeTimeoutMs(endpoint: HostEndpoint): number {
  const ceiling = endpoint.kind === 'lan' ? 3_000 : 6_000
  return Math.min(directProbeTimeoutMsForEndpoint(endpoint.address), ceiling)
}

/**
 * Start a retry at the next saved route. Each route then gets its full probe timeout instead of
 * a shrinking share, and routes missed in one round are reached in the next.
 */
export function rotateHostEndpointCandidates(
  candidates: readonly HostEndpoint[],
  offset: number
): HostEndpoint[] {
  if (candidates.length === 0) {
    return []
  }
  const start = ((offset % candidates.length) + candidates.length) % candidates.length
  return [...candidates.slice(start), ...candidates.slice(0, start)]
}

/**
 * Addresses to try while the active one is not connected: the last good route on this network first,
 * then the saved order. The active address is excluded because its physical session is already dialing.
 */
export function hostEndpointCandidates(
  endpoints: readonly HostEndpoint[],
  activeEndpoint: string,
  lastGoodEndpoint: string | null
): HostEndpoint[] {
  const candidates = endpoints.filter((endpoint) => endpoint.address !== activeEndpoint)
  if (!lastGoodEndpoint) {
    return candidates
  }
  const preferred = candidates.find((endpoint) => endpoint.address === lastGoodEndpoint)
  return preferred
    ? [preferred, ...candidates.filter((endpoint) => endpoint !== preferred)]
    : candidates
}

export type ReachableHostEndpoint = {
  endpoint: HostEndpoint
  client: RpcClient
}

/** Probe candidates in order; the returned client is authenticated and owned by the caller. */
export async function openFirstReachableHostEndpoint(args: {
  candidates: readonly HostEndpoint[]
  openDirect: (endpoint: string) => RpcClient
  signal: AbortSignal
  budgetMs: number
  now?: () => number
  onAttempt?: (endpoint: HostEndpoint) => void
}): Promise<ReachableHostEndpoint | null> {
  const now = args.now ?? Date.now
  const deadline = now() + args.budgetMs
  for (const endpoint of args.candidates) {
    if (args.signal.aborted || now() >= deadline) {
      return null
    }
    const probeTimeoutMs = hostEndpointProbeTimeoutMs(endpoint)
    // Leave a route the remaining budget would cut short for the next retry, where it gets a full probe.
    if (probeTimeoutMs > deadline - now()) {
      return null
    }
    args.onAttempt?.(endpoint)
    const client = await openAuthenticatedDirectEndpoint(
      () => args.openDirect(endpoint.address),
      probeTimeoutMs,
      args.signal
    )
    if (!client) {
      continue
    }
    if (args.signal.aborted) {
      client.close()
      return null
    }
    return { endpoint, client }
  }
  return null
}
