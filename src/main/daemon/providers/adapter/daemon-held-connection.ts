import { sameEndpointIdentity } from '../../endpoint/identity/daemon-endpoint-incarnation'
import type { DaemonClient } from '../../transport/client/daemon-client'
import { authenticateDaemonEndpoint } from '../../transport/client/daemon-endpoint-authentication'

const PING_TIMEOUT_MS = 10_000

/** Whether `connection` is still open but its daemon no longer owns the endpoint or answers. */
export async function isStrandedDaemonConnection(
  client: DaemonClient,
  connection: number,
  helloAttempts: number
): Promise<boolean> {
  const isStillOpen = (): boolean => client.getAuthenticatedConnectionGeneration() === connection
  const connected = client.getDaemonIdentity()
  if (!isStillOpen()) {
    return false
  }
  let isCurrent = false
  for (let attempt = 0; attempt < helloAttempts && isStillOpen(); attempt++) {
    const current = await authenticateDaemonEndpoint(client).catch(() => null)
    if (current) {
      isCurrent =
        connected !== null &&
        sameEndpointIdentity(connected, current) &&
        (await client.request('ping', undefined, PING_TIMEOUT_MS).then(
          () => true,
          () => false
        ))
      break
    }
  }
  return !isCurrent && isStillOpen()
}
