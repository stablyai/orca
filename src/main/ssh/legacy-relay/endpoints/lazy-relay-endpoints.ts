import type { SshConnection } from '../../connection/ssh-connection'
import type { LegacyRelayEndpoint, LegacyRelayEndpointListing } from './legacy-relay-endpoints'

// Only SSH targets with a legacy relay probe endpoints; keep the probe stack out of eager main.
export async function listLegacyRelayEndpoints(
  conn: SshConnection,
  targetId: string,
  signal?: AbortSignal
): Promise<LegacyRelayEndpointListing> {
  const endpoints = await import('./legacy-relay-endpoints')
  return endpoints.listLegacyRelayEndpoints(conn, targetId, signal)
}

export async function posixEndpointExited(
  conn: SshConnection,
  endpoint: LegacyRelayEndpoint
): Promise<boolean> {
  const endpoints = await import('./legacy-relay-endpoints')
  return endpoints.posixEndpointExited(conn, endpoint)
}
