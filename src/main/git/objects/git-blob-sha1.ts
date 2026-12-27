import { createHash } from 'node:crypto'

/** Git's blob object ID: SHA-1 of `blob <size>\0<bytes>`. */
export function gitBlobSha1(bytes: Uint8Array): string {
  return createHash('sha1').update(`blob ${bytes.byteLength}\0`).update(bytes).digest('hex')
}
