import { createHash } from 'node:crypto'

/** Public context identity changes without changing the physical journal's ownership/order. */
export function journalContextEpoch(epoch: string, boundary: number): string {
  return boundary > 1
    ? `context-v1:${createHash('sha256')
        .update(JSON.stringify([epoch, boundary]))
        .digest('hex')}`
    : epoch
}
