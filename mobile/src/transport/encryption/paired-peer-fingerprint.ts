import { sha256 } from '@noble/hashes/sha256'
import { encodeBase64Bytes } from './base64-byte-codec'
import { decodeBase64Bytes } from '#shared/text/base64-bytes'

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
