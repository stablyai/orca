import type { RuntimeRpcResponse } from '../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { pairedRuntimeConnectionFromOffer } from '../../../shared/remote-runtime/pairing/paired-runtime-connection'
import { WebRuntimeClient } from '../web/runtime/client/web-runtime-client'
import { webRuntimeCredentialFor } from '../web/runtime/client/web-runtime-credentials'
import {
  closeActiveRuntimeClients,
  getClientForEnvironment,
  webRuntimeState
} from '../web/runtime/client/web-runtime-session'
import { setEndpointOverride } from '../web/pairing/web-runtime-endpoint-overrides'

const HEAL_PROBE_TIMEOUT_MS = 8_000

// Why: the web bundle is served by an orcad — `ws(s)://<origin>` reaches that host by
// construction, so it is always a candidate endpoint for the stored pairing.
export function servingOriginWebSocketEndpoint(): string | null {
  const { protocol, host } = window.location
  if (!host || (protocol !== 'http:' && protocol !== 'https:')) {
    return null
  }
  return `${protocol === 'https:' ? 'wss' : 'ws'}://${host}`
}

/**
 * Re-points the active environment at the serving origin when its stored endpoint is
 * dead — the common case being orcad relaunched on a different port. The stored device
 * token/pinned host key still authenticate that runtime on the new address, and only
 * the issuing host accepts them, so an answered `status.get` is itself the proof. On
 * success the redirect is recorded as an endpoint override (mutating `endpoints` would
 * be clobbered by the server-store merge resurrecting the stale entry), the cached
 * client is rebuilt, and the status listener in the caller sees `ready` and reloads.
 */
export async function healUnreachableActiveEnvironment(args: {
  isCancelled: () => boolean
  abortSignal: AbortSignal
}): Promise<void> {
  const environment = webRuntimeState.activeEnvironment
  const originEndpoint = servingOriginWebSocketEndpoint()
  if (!environment || !originEndpoint) {
    return
  }
  const preferred =
    environment.endpoints.find((entry) => entry.id === environment.preferredEndpointId) ??
    environment.endpoints[0]
  if (!preferred || preferred.endpoint === originEndpoint) {
    return
  }
  const probe = new WebRuntimeClient(
    pairedRuntimeConnectionFromOffer({
      endpoint: originEndpoint,
      deviceToken: preferred.deviceToken,
      publicKeyB64: preferred.publicKeyB64,
      pairedDeviceId: environment.pairedDeviceId
    }),
    {
      reconnect: false,
      // Why: probe callbacks are no-ops — a foreign host rejecting the token must not
      // forget the pairing — and cache:false keeps this source out of the shared map
      // the real client's credentialFor reads.
      credential: webRuntimeCredentialFor(
        environment,
        { forgetStoredToken: () => {}, forgetPairing: () => {} },
        { cache: false }
      )
    }
  )
  try {
    const response: RuntimeRpcResponse<unknown> = await probe.call('status.get', undefined, {
      timeoutMs: HEAL_PROBE_TIMEOUT_MS
    })
    // Why: a re-pair during the probe replaced the active environment — closing
    // clients or writing the override would hit a pairing this probe never verified.
    const active = webRuntimeState.activeEnvironment
    const stillActive =
      active?.id === environment.id &&
      (active.pairingRevision ?? active.createdAt) ===
        (environment.pairingRevision ?? environment.createdAt)
    if (args.isCancelled() || args.abortSignal.aborted || !response.ok || !stillActive) {
      return
    }
    setEndpointOverride(environment.id, {
      endpoint: originEndpoint,
      pairingRevision: environment.pairingRevision ?? environment.createdAt,
      forEndpoint: preferred.endpoint
    })
    closeActiveRuntimeClients()
    getClientForEnvironment(environment)
  } catch {
    // Why: a refused/timed-out probe means the origin is not this runtime — stay
    // unreachable and let the stored endpoint's own reconnect keep trying.
  } finally {
    probe.close()
  }
}
