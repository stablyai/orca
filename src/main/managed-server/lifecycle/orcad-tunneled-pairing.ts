import {
  encodePairingOffer,
  parsePairingCode
} from '../../../shared/remote-runtime/pairing/pairing'
import type { PairingOffer } from '../../../shared/remote-runtime/pairing/mobile-relay-pairing-offer'
import { classifyRemotePairingHostname } from '../../../shared/remote-runtime/pairing/remote-pairing-address'
import type { ServeReadiness } from '../../server/serve-readiness'

export function tunneledOrcadPairingCode(
  readiness: ServeReadiness,
  localPort: number,
  pairedOffer?: PairingOffer | null
): string {
  if (!pairedOffer && !readiness.pairing.available) {
    throw new Error(
      `This host’s Kairo server did not publish a pairing offer: ${readiness.pairing.guidance}`
    )
  }
  // An enrolled client keeps its grant; startup offers are for new clients.
  const offer =
    pairedOffer ?? (readiness.pairing.available ? parsePairingCode(readiness.pairing.url) : null)
  if (!offer) {
    throw new Error('This host’s Kairo server published an invalid pairing offer.')
  }
  const endpoint = new URL(offer.endpoint)
  if (
    (endpoint.protocol !== 'ws:' && endpoint.protocol !== 'wss:') ||
    classifyRemotePairingHostname(endpoint.hostname) !== 'loopback'
  ) {
    throw new Error('The pairing endpoint of this host’s Kairo server is not loopback-only.')
  }
  endpoint.hostname = '127.0.0.1'
  endpoint.port = String(localPort)
  return encodePairingOffer({ ...offer, endpoint: endpoint.toString() })
}
