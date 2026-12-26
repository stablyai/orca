import { createHash } from 'node:crypto'

export function gitBlobObjectId(bytes: Uint8Array, oidLength: number): string {
  const algorithm = oidLength === 64 ? 'sha256' : 'sha1'
  return createHash(algorithm).update(`blob ${bytes.byteLength}\0`).update(bytes).digest('hex')
}
