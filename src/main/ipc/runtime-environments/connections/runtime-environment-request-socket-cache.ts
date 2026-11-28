import type { PairedRuntimeConnection } from '../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES } from '../../../../shared/remote-runtime/protocol/electron-remote-runtime-client-capabilities'
import { RemoteRuntimeRequestConnection } from '../../../../shared/remote-runtime/requests/remote-runtime-request-connection'
import type { RuntimeRpcResponse } from '../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { runtimeEnvironmentConnectionPairingKey as getPairingKey } from './runtime-environment-capability-evidence'
import {
  closeCachedConnection,
  dialOnceAdmitted,
  noteRuntimeEnvironmentTransportCreated
} from './runtime-environment-transport-lifecycle'

type CachedRuntimeConnection = {
  pairingKey: string
  connection: RemoteRuntimeRequestConnection
}

/** One request socket per server, reused while its pairing stays the same. */
const requestConnections = new Map<string, CachedRuntimeConnection>()

export function cachedRuntimeRequestConnectionIds(): IterableIterator<string> {
  return requestConnections.keys()
}

export function isCachedRuntimeRequestConnectionReady(
  environmentId: string,
  pairingKey: string
): boolean {
  const cached = requestConnections.get(environmentId)
  return cached?.pairingKey === pairingKey && cached.connection.isReady()
}

export function sendCachedRuntimeRequest<TResult>(
  environmentId: string,
  pairedConnection: PairedRuntimeConnection,
  method: string,
  params: unknown,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<RuntimeRpcResponse<TResult>> {
  const pairingKey = getPairingKey(pairedConnection)
  const cached = requestConnections.get(environmentId)
  if (cached && cached.pairingKey === pairingKey) {
    return cached.connection.request(method, params, timeoutMs, signal)
  }
  cached?.connection.close()
  const created = {
    pairingKey,
    connection: new RemoteRuntimeRequestConnection(
      pairedConnection,
      ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES
    )
  }
  requestConnections.set(environmentId, created)
  noteRuntimeEnvironmentTransportCreated(environmentId)
  // A caller that resolved this server before its removal must not open a socket to it.
  return dialOnceAdmitted(
    environmentId,
    () => created.connection.request<TResult>(method, params, timeoutMs, signal),
    () => {
      if (requestConnections.get(environmentId) === created) {
        closeCachedConnection(requestConnections, environmentId)
      }
    }
  )
}

/** Closes and forgets the server's request socket; one whose close throws stays for the retry. */
export function closeCachedRuntimeRequestConnection(environmentId: string): void {
  closeCachedConnection(requestConnections, environmentId)
}
