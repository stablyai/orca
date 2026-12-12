import {
  runtimeHostStatusBlockedReason,
  runtimeHostStatusError,
  type RuntimeHostStatusResponse
} from '../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { PairedRuntimeConnection } from '../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import {
  PAIRING_GET_DIRECT_ENDPOINTS_METHOD,
  PairingGetDirectEndpointsResultSchema
} from '../../../../shared/remote-runtime/pairing/pairing-direct-endpoints-contract'
import { verifyRemotePairingRuntimeStatus } from '../../../../shared/remote-runtime/pairing/remote-pairing-verification'
import { ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES } from '../../../../shared/remote-runtime/protocol/electron-remote-runtime-client-capabilities'
import { RemoteRuntimeClientError } from '../../../../shared/remote-runtime/remote-runtime-client-error'
import { sendRemoteRuntimeRequestOnOwnSocket } from '../../../../shared/remote-runtime/requests/remote-runtime-request-own-socket'
import { sendRemoteRuntimeRequestOnSocket } from '../../../../shared/remote-runtime/requests/remote-runtime-request-socket'
import { RouteError } from '../../../../shared/remote-runtime/routes/route-preferences'
import type { VerifiedRoute } from '../../../../shared/remote-runtime/routes/route-dial'
import type { RuntimeStatus } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'

export class DirectProbeFailure extends RouteError {
  constructor(
    readonly failure: Extract<RuntimeHostStatusResponse, { ok: false }>,
    trust: boolean
  ) {
    super(
      trust ? 'trust' : runtimeHostStatusBlockedReason(failure) ? 'authorization' : 'unreachable'
    )
  }
}

/** Bypass the active one-link socket. A response from the old path proves nothing about a candidate. */
export async function probeDesktopRoute(
  paired: PairedRuntimeConnection,
  endpoint: string,
  timeoutMs: number | undefined,
  signal: AbortSignal,
  responseTimeoutMs = 15_000
): Promise<VerifiedRoute<RuntimeHostStatusResponse>> {
  let response: RuntimeHostStatusResponse
  try {
    response = await sendRemoteRuntimeRequestOnOwnSocket<RuntimeStatus>(
      { ...paired, endpoint, directRoute: undefined },
      'status.get',
      undefined,
      timeoutMs ?? 15_000,
      undefined,
      undefined,
      signal,
      ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES,
      undefined,
      undefined,
      undefined,
      undefined,
      responseTimeoutMs
    )
  } catch (error) {
    const trust =
      error instanceof RemoteRuntimeClientError &&
      (error.pairingStage === 'host-identity' || /certificate|TLS|public key/i.test(error.message))
    throw new DirectProbeFailure(runtimeHostStatusError(error), trust)
  }
  if (!response.ok) {
    throw new DirectProbeFailure(response, false)
  }
  const check = verifyRemotePairingRuntimeStatus(response.result)
  if (!check.ok) {
    throw new DirectProbeFailure(
      {
        id: response.id,
        ok: false,
        error: { code: 'protocol_version_mismatch', message: check.message }
      },
      false
    )
  }
  return { value: response }
}

export async function discoverDesktopRoutes(
  connection: PairedRuntimeConnection,
  signal: AbortSignal
): Promise<string[]> {
  const response = await sendRemoteRuntimeRequestOnSocket<unknown>(
    connection,
    PAIRING_GET_DIRECT_ENDPOINTS_METHOD,
    {},
    5000,
    undefined,
    undefined,
    signal,
    ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES
  )
  const parsed = response.ok
    ? PairingGetDirectEndpointsResultSchema.safeParse(response.result)
    : null
  if (!parsed?.success) {
    throw new RouteError('unsupported')
  }
  return parsed.data.endpoints
}
