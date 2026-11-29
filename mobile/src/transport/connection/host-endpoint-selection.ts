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
 * Share the remaining selection budget across the routes still to try, so a slow early address
 * cannot consume the whole budget and leave a working later address untried.
 */
export function shareHostEndpointProbeBudget(
  endpoint: HostEndpoint,
  remainingMs: number,
  remainingCandidates: number
): number {
  const share = Math.floor(remainingMs / Math.max(remainingCandidates, 1))
  return Math.max(1, Math.min(hostEndpointProbeTimeoutMs(endpoint), share))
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
}): Promise<ReachableHostEndpoint | null> {
  const now = args.now ?? Date.now
  const deadline = now() + args.budgetMs
  for (const [index, endpoint] of args.candidates.entries()) {
    if (args.signal.aborted || now() >= deadline) {
      return null
    }
    const client = await openAuthenticatedDirectEndpoint(
      () => args.openDirect(endpoint.address),
      shareHostEndpointProbeBudget(endpoint, deadline - now(), args.candidates.length - index),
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
