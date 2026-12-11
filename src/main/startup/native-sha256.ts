import { createHash } from 'node:crypto'
import { setSha256Digest } from '../../shared/hashing/sha256'

export function nativeSha256(message: Uint8Array): Uint8Array {
  return new Uint8Array(createHash('sha256').update(message).digest())
}

export function installNativeSha256Digest(): void {
  setSha256Digest(nativeSha256)
}
