// One control socket per paired machine for its relayed WSL hosts, with binary channels whatever the
// pairing (direct or Relay): a relayed stream always rides a channel, so a terminal's input has a
// route, and a channel stream ends with its socket instead of replaying unchecked on a reconnect.
import { RemoteRuntimeSharedControlConnection } from '../../../../shared/remote-runtime/control/remote-runtime-shared-control-connection'
import type { PairedRuntimeConnection } from '../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { runtimeEnvironmentConnectionPairingKey } from '../connections/runtime-environment-capability-evidence'
import { desktopRuntimeClientCapabilities } from '../connections/runtime-environment-shared-control-policy'
import { MOBILE_RELAY_HOST_ROWS_CHANGED_EVENT_RUNTIME_CAPABILITY } from '../../../../shared/remote-runtime/relay/mobile-desktop-relay-contract'
import {
  onRemoteRuntimeOneLinkReleased,
  relayedHostLinkOptions
} from '../connections/runtime-environment-relay-link'

type Cached = { pairingKey: string; connection: RemoteRuntimeSharedControlConnection }

const connections = new Map<string, Cached>()

export function relayedWslHostConnection(
  pairedEnvironmentId: string,
  pairedConnection: PairedRuntimeConnection
): RemoteRuntimeSharedControlConnection {
  const pairingKey = runtimeEnvironmentConnectionPairingKey(pairedConnection)
  const cached = connections.get(pairedEnvironmentId)
  if (cached?.pairingKey === pairingKey) {
    return cached.connection
  }
  cached?.connection.close()
  const connection = new RemoteRuntimeSharedControlConnection(pairedConnection, {
    // Says this client hears the machine's relay-list events: its list read holds the machine's
    // watch while this socket is open, so it announces each host starting, stopping or sleeping.
    clientCapabilities: [
      ...desktopRuntimeClientCapabilities(pairedEnvironmentId),
      MOBILE_RELAY_HOST_ROWS_CHANGED_EVENT_RUNTIME_CAPABILITY
    ],
    // A Relay pairing's endpoint is a `relay:` address: it is reached only over its Relay link.
    ...relayedHostLinkOptions(pairedEnvironmentId, pairedConnection),
    appHeartbeat: {}
  })
  connections.set(pairedEnvironmentId, { pairingKey, connection })
  return connection
}

onRemoteRuntimeOneLinkReleased((environmentId) => closeRelayedWslHostConnection(environmentId))

/** The paired machine was disconnected, re-paired or removed: its relayed streams end with it. */
export function closeRelayedWslHostConnection(pairedEnvironmentId: string): void {
  connections.get(pairedEnvironmentId)?.connection.close()
  connections.delete(pairedEnvironmentId)
}
