import { parsePairingCode } from '../../../shared/remote-runtime/pairing/pairing'
import { pairedRuntimeConnectionFromOffer } from '../../../shared/remote-runtime/pairing/paired-runtime-connection'
import type { PairingOffer } from '../../../shared/remote-runtime/pairing/mobile-relay-pairing-offer'
import { sendRemoteRuntimeRequestOnSocket } from '../../../shared/remote-runtime/requests/remote-runtime-request-socket'
import { RemoteRuntimeClientError } from '../../../shared/remote-runtime/remote-runtime-client-error'
import type { RuntimeRpcResponse } from '../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { isHostKeyMismatchError } from '#shared/remote-runtime/requests/remote-runtime-request-frames'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import { assertRuntimeCompatible } from '../connection/remote-runtime-compat-gate'
import { RuntimeClientError } from '../connection/types'

// `environment add` works offline; a short probe keeps an unreachable host from stalling it.
const STATUS_PROBE_TIMEOUT_MS = 5_000

const NEW_CODE_STEP =
  'Show a new pairing code on the host (`orca pair`, or Settings → Remote Orca Servers in Orca) and run `orca environment add` again.'

function pairingCodeRefused(): RuntimeClientError {
  return new RuntimeClientError(
    'unauthorized',
    `The host refused this pairing code. It may have expired or already been used by another device. ${NEW_CODE_STEP}`
  )
}

function pairingCodeOfAnotherHost(): RuntimeClientError {
  return new RuntimeClientError(
    'invalid_argument',
    `The host that answered does not match this pairing code, so nothing was saved. ${NEW_CODE_STEP}`
  )
}

function mobileOnlyLink(): RuntimeClientError {
  return new RuntimeClientError(
    'invalid_argument',
    'This link grants mobile-only access. Generate a link for another Orca client.'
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
  let status: RuntimeRpcResponse<RpcResultByMethod['status.get']>
  try {
    status = await send<RpcResultByMethod['status.get']>(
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
    if (isHostKeyMismatchError(error)) {
      throw pairingCodeOfAnotherHost()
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
  assertRuntimeCompatible(status.result, 'the server')
  return {
    offer,
    capabilities: status.result.capabilities,
    runtimeId: status.result.runtimeId,
    hostPlatform: status.result.hostPlatform
  }
}
