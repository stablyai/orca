import { sameEndpointIdentity } from '../../endpoint/identity/daemon-endpoint-incarnation'
import type { DaemonClient } from '../../transport/client/daemon-client'
import { authenticateDaemonEndpoint } from '../../transport/client/daemon-endpoint-authentication'

const HELD_CONNECTION_PING_TIMEOUT_MS = 10_000

/** Whether `connection` is still open but its daemon no longer answers or owns the endpoint. */
export async function isStrandedDaemonConnection(
  client: DaemonClient,
  connection: number
): Promise<boolean> {
  const isStillOpen = (): boolean => client.getAuthenticatedConnectionGeneration() === connection
  const connected = client.getDaemonIdentity()
  if (!connected || !isStillOpen()) {
    return false
  }
  const isCurrent = await Promise.all([
    authenticateDaemonEndpoint(client),
    client.request('ping', undefined, HELD_CONNECTION_PING_TIMEOUT_MS)
  ]).then(
    ([current]) => current !== null && sameEndpointIdentity(connected, current),
    () => false
  )
  return !isCurrent && isStillOpen()
}
