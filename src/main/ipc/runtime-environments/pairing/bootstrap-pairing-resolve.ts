import { encodePairingOffer } from '../../../../shared/remote-runtime/pairing/pairing'
import { PAIRING_OFFER_VERSION } from '../../../../shared/remote-runtime/pairing/mobile-relay-pairing-offer'
import {
  bootstrapPairingUrl,
  parseBootstrapPairingLink
} from '../../../../shared/remote-runtime/pairing/bootstrap-pairing-link'
import type { BootstrapPairingProbe } from '../../../../shared/remote-runtime/pairing/bootstrap-pairing-probe'
import {
  isValidBootstrapPairingProof,
  type BootstrapPairingAnswer
} from '../../../runtime/rpc/server/pairing/bootstrap-pairing'

const PROBE_TIMEOUT_MS = 4_000

export type BootstrapFetch = (url: string, init: RequestInit) => Promise<Response>

function asAnswer(value: unknown): BootstrapPairingAnswer | null {
  if (!value || typeof value !== 'object') {
    return null
  }
  const v = 'v' in value ? value.v : undefined
  const publicKeyB64 = 'publicKeyB64' in value ? value.publicKeyB64 : undefined
  const proof = 'proof' in value ? value.proof : undefined
  return v === 1 &&
    typeof publicKeyB64 === 'string' &&
    /^[A-Za-z0-9+/]{43}=$/.test(publicKeyB64) &&
    typeof proof === 'string' &&
    proof.length <= 128
    ? { v: 1, publicKeyB64, proof }
    : null
}

export type ResolvedBootstrapPairing =
  | { state: 'not-bootstrap' }
  | { state: 'ready'; pairingCode: string }
  | Exclude<BootstrapPairingProbe, { state: 'ready' }>

/**
 * A bootstrap link becomes an ordinary pairing link once its server answers with a key proven by
 * the link's token. Until then it is waiting (not started, not reachable, or already used).
 */
export async function resolveBootstrapPairing(
  input: string,
  fetchImpl: BootstrapFetch = fetch,
  now: () => number = Date.now
): Promise<ResolvedBootstrapPairing> {
  const pairing = parseBootstrapPairingLink(input)
  if (!pairing) {
    return { state: 'not-bootstrap' }
  }
  if (pairing.expiresAt <= now()) {
    return { state: 'invalid', reason: 'expired' }
  }
  let response: Response
  try {
    response = await fetchImpl(bootstrapPairingUrl(pairing), {
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
      redirect: 'error'
    })
  } catch {
    return { state: 'waiting', reason: 'unreachable' }
  }
  if (response.status !== 200) {
    return { state: 'waiting', reason: 'not-offered' }
  }
  let answer: BootstrapPairingAnswer | null
  try {
    answer = asAnswer(await response.json())
  } catch {
    answer = null
  }
  if (!answer || !isValidBootstrapPairingProof(pairing.token, pairing.deviceId, answer)) {
    // Someone answers at that address without the token: never pin its key.
    return { state: 'invalid', reason: 'proof-mismatch' }
  }
  return {
    state: 'ready',
    pairingCode: encodePairingOffer({
      v: PAIRING_OFFER_VERSION,
      endpoint: pairing.endpoint,
      deviceToken: pairing.token,
      publicKeyB64: answer.publicKeyB64,
      pairedDeviceId: pairing.deviceId,
      scope: 'runtime'
    })
  }
}

/** The new server's state only; the resolved link (with its token) never leaves main. */
export async function probeBootstrapPairing(pairingCode: unknown): Promise<BootstrapPairingProbe> {
  const resolved = await resolveBootstrapPairing(typeof pairingCode === 'string' ? pairingCode : '')
  if (resolved.state === 'not-bootstrap') {
    return { state: 'invalid', reason: 'not-a-bootstrap-link' }
  }
  return resolved.state === 'ready' ? { state: 'ready' } : resolved
}
