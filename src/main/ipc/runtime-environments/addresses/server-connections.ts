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

/** Requests are waiting on a working connection, which redialing would fail. */
export function serverIsBusy(environmentId: string): boolean {
  const control = sharedControlConnections.get(environmentId)?.connection
  if (control && !control.isReady()) {
    return false
  }
  const waiting = [control, openRelayedWslHostConnection(environmentId)].some(
    (link) => link?.isReady() && link.getDiagnostics().pendingRequestCount > 0
  )
  return (
    waiting || (requestConnections.get(environmentId)?.connection.hasPendingRequests() ?? false)
  )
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
    working
  }: { answer: ServerStatusAnswer | null; moved: boolean; working: boolean }
): void {
  const control = sharedControlConnections.get(environmentId)?.connection
  const dialed = control?.socketGeneration.peek()
  if (answer && !working) {
    // Replaces a check still waiting on the old address, and connects a first control socket.
    getOwnedRuntimeEnvironmentStatusOwner(environmentId)?.acceptVerified(answer)
  }
  const redial = moved ? { replaceReady: true as const } : {}
  if (control?.socketGeneration.peek() === dialed) {
    control?.reconnectNow(redial)
  }
  openRelayedWslHostConnection(environmentId)?.reconnectNow(redial)
  if (moved) {
    // It has no keepalive, so typing would wait out a request timeout on a dead one.
    requestConnections.get(environmentId)?.connection.close()
  }
  if (!working) {
    probeAllRemoteRuntimeSocketsNow()
  }
}
