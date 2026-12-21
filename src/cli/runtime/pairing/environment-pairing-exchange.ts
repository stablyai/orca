import { parsePairingCode } from '../../../shared/remote-runtime/pairing/pairing'
import { pairedRuntimeConnectionFromOffer } from '../../../shared/remote-runtime/pairing/paired-runtime-connection'
import type { PairingOffer } from '../../../shared/remote-runtime/pairing/mobile-relay-pairing-offer'
import { sendRemoteRuntimeRequestOnSocket } from '../../../shared/remote-runtime/requests/remote-runtime-request-socket'
import { RemoteRuntimeClientError } from '../../../shared/remote-runtime/remote-runtime-client-error'
import type { RuntimeRpcResponse } from '../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeStatus } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { RuntimeClientError } from '../connection/types'

// `environment add` works offline; a short probe keeps an unreachable host from stalling it.
const STATUS_PROBE_TIMEOUT_MS = 5_000

function pairingCodeRefused(): RuntimeClientError {
  return new RuntimeClientError(
    'unauthorized',
    'The host refused this pairing code. It may have expired or already been used by another device. Show a new pairing code on the host (`orca pair`, or Settings → Remote Quibo Servers in Quibo) and run `orca environment add` again.'
  )
}

function mobileOnlyLink(): RuntimeClientError {
  return new RuntimeClientError(
    'invalid_argument',
    'This link grants mobile-only access. Generate a link for another Quibo client.'
  )
}

/** Best effort: the host's capabilities for a later ticket exchange, or null when it can't be reached. */
export async function probeCliPairingCode(
  pairingCode: string,
  send: typeof sendRemoteRuntimeRequestOnSocket = sendRemoteRuntimeRequestOnSocket
): Promise<{
  offer: PairingOffer
  capabilities: readonly string[] | undefined
  runtimeId: string
  hostPlatform?: NodeJS.Platform
} | null> {
  const offer = parsePairingCode(pairingCode)
  if (!offer) {
    // The store reports the invalid code.
    return null
  }
  // A phone's pairing is the phone app's alone; the host takes its calls as the person's.
  if (offer.scope === 'mobile') {
    throw mobileOnlyLink()
  }
  let status: RuntimeRpcResponse<RuntimeStatus>
  try {
    status = await send<RuntimeStatus>(
      pairedRuntimeConnectionFromOffer(offer),
      'status.get',
      undefined,
      STATUS_PROBE_TIMEOUT_MS,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined
    )
  } catch (error) {
    // A reachable host that refuses the code: saving it would only fail later.
    if (error instanceof RemoteRuntimeClientError && error.code === 'unauthorized') {
      throw pairingCodeRefused()
    }
    return null
  }
  if (!status.ok) {
    if (status.error.code === 'unauthorized') {
      throw pairingCodeRefused()
    }
    return null
  }
  if (typeof status.result !== 'object' || status.result === null) {
    return null
  }
  // Older codes may omit the scope; the host's answer names it.
  if (status.result.deviceScope === 'mobile') {
    throw mobileOnlyLink()
  }
  if (typeof status.result.runtimeId !== 'string' || status.result.runtimeId.length === 0) {
    return null
  }
  return {
    offer,
    capabilities: status.result.capabilities,
    runtimeId: status.result.runtimeId,
    hostPlatform: status.result.hostPlatform
  }
}
