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
import { noteRelayedWslHostListOutdated } from './relayed-wsl-host-idle-marks'
import { handleDesktopSharedControlRequest } from '../requests/desktop-staged-reply-policy'

type Cached = { pairingKey: string; connection: RemoteRuntimeSharedControlConnection }

const connections = new Map<string, Cached>()
// Machines whose last list read failed: their next ready socket reads it once more.
const relistOnNextReady = new Set<string>()
// List reads in flight per machine: one that dialled the socket goes out on it once it is ready,
// so that ready needs no second read (else a socket that keeps dropping repeats it unthrottled).
const listReadsInFlight = new Map<string, number>()
let listStale: (pairedEnvironmentId: string) => void = () => {}

/** Where a machine whose list must be read again on its new socket is reported (the window). */
export function onRelayedWslHostListStale(listener: (pairedEnvironmentId: string) => void): void {
  listStale = listener
}

/** Counts a list read on this machine from its send until it settles; returns its end. */
export function beginRelayedWslHostListRead(pairedEnvironmentId: string): () => void {
  listReadsInFlight.set(pairedEnvironmentId, (listReadsInFlight.get(pairedEnvironmentId) ?? 0) + 1)
  let ended = false
  return () => {
    if (ended) {
      return
    }
    ended = true
    const left = (listReadsInFlight.get(pairedEnvironmentId) ?? 1) - 1
    if (left > 0) {
      listReadsInFlight.set(pairedEnvironmentId, left)
    } else {
      listReadsInFlight.delete(pairedEnvironmentId)
    }
  }
}

/** A list read on this machine failed: retried once its next socket is ready, never on a timer. */
export function relistRelayedWslHostsOnNextReady(pairedEnvironmentId: string): void {
  relistOnNextReady.add(pairedEnvironmentId)
}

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
  let readied = false
  const connection = new RemoteRuntimeSharedControlConnection(pairedConnection, {
    // Says this client hears the machine's relay-list events: its list read holds the machine's
    // watch while this socket is open, so it announces each host starting, stopping or sleeping.
    clientCapabilities: [
      ...desktopRuntimeClientCapabilities(pairedEnvironmentId),
      MOBILE_RELAY_HOST_ROWS_CHANGED_EVENT_RUNTIME_CAPABILITY
    ],
    handleRequest: handleDesktopSharedControlRequest,
    // A Relay pairing's endpoint is a `relay:` address: it is reached only over its Relay link.
    ...relayedHostLinkOptions(pairedEnvironmentId, pairedConnection),
    appHeartbeat: {},
    onSocketClosed: () => noteRelayedWslHostListOutdated(pairedEnvironmentId),
    // A list read holds the machine's change watch only on the socket it was read on: each
    // reconnect reads it again, so the new socket holds it and any change missed meanwhile shows.
    onReady: () => {
      const reconnected = readied
      readied = true
      const pending = relistOnNextReady.delete(pairedEnvironmentId) || reconnected
      if (pending && !listReadsInFlight.has(pairedEnvironmentId)) {
        listStale(pairedEnvironmentId)
      }
    }
  })
  connections.set(pairedEnvironmentId, { pairingKey, connection })
  return connection
}

onRemoteRuntimeOneLinkReleased((environmentId) => closeRelayedWslHostConnection(environmentId))

/** The paired machine was disconnected, re-paired or removed: its relayed streams end with it. */
export function closeRelayedWslHostConnection(pairedEnvironmentId: string): void {
  connections.get(pairedEnvironmentId)?.connection.close()
  connections.delete(pairedEnvironmentId)
  relistOnNextReady.delete(pairedEnvironmentId)
}
