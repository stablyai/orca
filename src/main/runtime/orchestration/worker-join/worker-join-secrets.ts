import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'

/** Random URL-safe text for ids, link secrets and tunnel credentials. */
export function randomToken(bytes: number): string {
  return randomBytes(bytes).toString('base64url')
}

export function hashSecret(secret: string): string {
  return createHash('sha256').update(secret, 'utf-8').digest('hex')
}

/** Constant-time comparison of a presented secret with its stored hash. */
export function secretMatchesHash(secret: string, storedHash: string): boolean {
  const presented = Buffer.from(hashSecret(secret), 'hex')
  const stored = Buffer.from(storedHash, 'hex')
  return presented.length === stored.length && timingSafeEqual(presented, stored)
}
