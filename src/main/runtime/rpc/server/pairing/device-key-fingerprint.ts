import { createHash } from 'node:crypto'

const PUBLIC_KEY_BYTES = 32
const FINGERPRINT_BYTES = 8

/** Formats a 32-byte Ed25519 public key into the same 4x4 uppercase hex SHA-256 fingerprint shown on mobile. */
export function formatDeviceKeyFingerprint(publicKeyB64: string | undefined): string | undefined {
  if (!publicKeyB64) {
    return undefined
  }
  const trimmed = publicKeyB64.trim()
  if (!/^[A-Za-z0-9+/]+=*$/.test(trimmed)) {
    return undefined
  }
  const bytes = Buffer.from(trimmed, 'base64')
  if (bytes.byteLength !== PUBLIC_KEY_BYTES || bytes.toString('base64') !== trimmed) {
    return undefined
  }
  const hex = createHash('sha256')
    .update(bytes)
    .digest('hex')
    .slice(0, FINGERPRINT_BYTES * 2)
    .toUpperCase()
  return `${hex.slice(0, 4)} ${hex.slice(4, 8)} ${hex.slice(8, 12)} ${hex.slice(12, 16)}`
}
