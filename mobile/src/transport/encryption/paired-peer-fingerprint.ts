import { sha256 } from '@noble/hashes/sha256'
import { decodeBase64Bytes, encodeBase64Bytes } from './base64-byte-codec'

export function pairedPeerFingerprint(publicKeyB64: string): string | undefined {
  try {
    const bytes = decodeBase64Bytes(publicKeyB64)
    return bytes.length === 32
      ? encodeBase64Bytes(sha256(bytes))
          .replaceAll('+', '-')
          .replaceAll('/', '_')
          .replace(/=+$/, '')
      : undefined
  } catch {
    return undefined
  }
}
