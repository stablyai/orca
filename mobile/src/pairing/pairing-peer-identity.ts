import { sha256 } from '@noble/hashes/sha256'
import type { PairingOffer } from '../../../src/shared/remote-runtime/pairing/mobile-relay-pairing-offer'
import { redactSocketEndpoint } from '../diagnostics/connection/socket-event-debug'
import { decodeCanonicalBase64Bytes } from '../transport/encryption/base64-byte-codec'

const FINGERPRINT_BYTES = 8

export type PairingPeerIdentity = {
  endpointHost: string | null
  fingerprint: string | null
  usesRelay: boolean
}

/** Short SHA-256 fingerprint of a 32-byte host identity key, grouped in 4-hex chunks for visual comparison. */
export function formatHostKeyFingerprint(publicKeyB64: string): string | null {
  const bytes = decodeCanonicalBase64Bytes(publicKeyB64)
  if (!bytes || bytes.byteLength !== 32) {
    return null
  }
  const digest = sha256(bytes)
  const hex = Array.from(digest.subarray(0, FINGERPRINT_BYTES), (byte) =>
    byte.toString(16).padStart(2, '0').toUpperCase()
  ).join('')
  return `${hex.slice(0, 4)} ${hex.slice(4, 8)} ${hex.slice(8, 12)} ${hex.slice(12, 16)}`
}

export function resolvePairingPeerIdentity(offer: PairingOffer): PairingPeerIdentity {
  const redacted = redactSocketEndpoint(offer.endpoint)
  const endpointHost =
    redacted && redacted !== '(invalid endpoint)' && redacted !== '(empty)' ? redacted : null
  return {
    endpointHost,
    fingerprint: formatHostKeyFingerprint(offer.publicKeyB64),
    usesRelay: offer.relay !== undefined
  }
}
