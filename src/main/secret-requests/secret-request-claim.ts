import { timingSafeEqual } from 'node:crypto'

/** Compares a requester's claim in constant time, so a wrong one leaks nothing about the right one. */
export function sameSecretRequestClaim(a: string, b: string): boolean {
  const left = Buffer.from(a)
  const right = Buffer.from(b)
  return left.length === right.length && timingSafeEqual(left, right)
}
