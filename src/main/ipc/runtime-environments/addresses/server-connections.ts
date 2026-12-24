import type { RemoteRuntimeSharedControlConnection } from '../../../../shared/remote-runtime/control/remote-runtime-shared-control-connection'
import { environmentsReaching } from '../../../../shared/remote-runtime/pairing/paired-teammate-views'
import { probeAllRemoteRuntimeSocketsNow } from '../../../../shared/remote-runtime/remote-runtime-socket-liveness'
import {
  requestConnections,
  sharedControlConnections
} from '../connections/runtime-environment-connection-caches'
import { getOwnedRuntimeEnvironmentStatusOwner } from '../connections/runtime-environment-request-connections'
import { openRelayedWslHostConnection } from '../relayed-wsl/relayed-wsl-host-connection'
import { LINK_CHECK_MS } from './server-address-policy'
import type { ServerStatusAnswer } from './server-address-probe'

export function hasWorkingLink(environmentId: string): boolean {
  return sharedControlConnections.get(environmentId)?.connection.isReady() ?? false
}

/** Requests are waiting on a working server, which redialing would fail. */
export function serverIsBusy(environmentId: string): boolean {
  return (
    hasWorkingLink(environmentId) &&
    [...environmentsReaching(environmentId)].some(
      (id) =>
        isWaiting(sharedControlConnections.get(id)?.connection) ||
        isWaiting(openRelayedWslHostConnection(id)) ||
        requestConnections.get(id)?.connection.hasPendingRequests()
    )
  )
}

function isWaiting(link: RemoteRuntimeSharedControlConnection | undefined): boolean {
  return link !== undefined && link.isReady() && link.getDiagnostics().pendingRequestCount > 0
}

/** Asks on the control connection itself; anything heard back counts, not only the reply. */
export async function serverLinkAnswers(
  environmentId: string,
  signal: AbortSignal
): Promise<boolean> {
  const control = sharedControlConnections.get(environmentId)
  if (!control?.connection.isReady()) {
    return false
  }
  const askedAt = Date.now()
  await control.connection
    .request('status.get', { probe: true }, LINK_CHECK_MS, undefined, signal)
    .catch(() => undefined)
  return (control.answeredAt() ?? 0) >= askedAt
}

/** Opens this server's cached connections again, at the address it is now dialed at. */
export function redialServer(
  environmentId: string,
  {
    answer,
    moved,
    working,
    lost
  }: { answer: ServerStatusAnswer | null; moved: boolean; working: boolean; lost: boolean }
): void {
  const control = sharedControlConnections.get(environmentId)?.connection
  const dialed = control?.socketGeneration.peek()
  if (answer && !working) {
    // Replaces a check still waiting on the old address, and connects a first control socket.
    getOwnedRuntimeEnvironmentStatusOwner(environmentId)?.acceptVerified(answer)
  }
  // A request already sent may still finish where it is; sent again, it could run twice.
  const redial = (link: RemoteRuntimeSharedControlConnection | undefined): void =>
    link?.reconnectNow(moved && (lost || !isWaiting(link)) ? { replaceReady: true } : {})
  if (control?.socketGeneration.peek() === dialed) {
    redial(control)
  }
  for (const id of environmentsReaching(environmentId)) {
    if (id !== environmentId) {
      redial(sharedControlConnections.get(id)?.connection)
    }
    redial(openRelayedWslHostConnection(id))
    const requests = moved ? requestConnections.get(id)?.connection : undefined
    if (requests && !lost && requests.hasPendingRequests()) {
      // Forgotten rather than closed: it closes itself once idle.
      requestConnections.delete(id)
    } else {
      // It has no keepalive, so typing would wait out a request timeout on a dead one.
      requests?.close()
    }
  }
  if (!working) {
    probeAllRemoteRuntimeSocketsNow()
  }
}
