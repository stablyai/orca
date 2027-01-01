import { isLoopbackEndpoint } from '../../../src/shared/network/loopback-address'
import type { PairingOffer } from '../../../src/shared/remote-runtime/pairing/mobile-relay-pairing-offer'
import type { ConnectOptions, connect } from '../transport/rpc/direct-rpc-connect'
import { isUnreachableFromPhone } from '../transport/connection/undialable-direct-endpoint'
import {
  PairingCodeRejectedError,
  racePairingCandidates,
  type PairingCandidate,
  type PairingCandidateWinner
} from './pairing-candidate-race'
import type { PairingCandidateClient } from './mobile-relay-physical-client'

/**
 * A Relay offer with nothing to advertise carries the desktop's own loopback listener, which a phone
 * cannot reach (#53751), so Relay pairs alone. A simulator on the desktop's machine can reach it, so
 * loopback is dialed once after Relay fails; link-local never answers a phone.
 */
export function planDirectPairingCandidate(args: {
  offer: Pick<PairingOffer, 'endpoint' | 'deviceToken' | 'publicKeyB64'>
  relayOffer: boolean
  connect: typeof connect
  options: ConnectOptions
  // Registered as soon as it dials, so dispose() closes it whatever happens next.
  track: (client: PairingCandidateClient) => void
}): { candidates: PairingCandidate[]; lastResort: (() => PairingCandidate) | null } {
  const { offer } = args
  const candidate = (): PairingCandidate => {
    const client = args.connect(offer.endpoint, offer.deviceToken, offer.publicKeyB64, args.options)
    args.track(client)
    return { path: 'direct', client }
  }
  if (!args.relayOffer || !isUnreachableFromPhone(offer.endpoint)) {
    return { candidates: [candidate()], lastResort: null }
  }
  return { candidates: [], lastResort: isLoopbackEndpoint(offer.endpoint) ? candidate : null }
}

export async function racePairingWithLastResort(
  candidates: readonly PairingCandidate[],
  lastResort: (() => PairingCandidate) | null,
  isDisposed: () => boolean
): Promise<PairingCandidateWinner> {
  try {
    return await racePairingCandidates(candidates)
  } catch (error) {
    const refused = error instanceof PairingCodeRejectedError && error.byDesktop
    if (!lastResort || refused || isDisposed()) {
      throw error
    }
    try {
      return await racePairingCandidates([lastResort()])
    } catch (lastError) {
      // A desktop that answered and refused the code says more than the unreachable route's failure.
      throw lastError instanceof PairingCodeRejectedError ? lastError : error
    }
  }
}
