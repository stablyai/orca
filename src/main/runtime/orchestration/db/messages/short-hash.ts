import { createHash } from 'node:crypto'

/** A stable 24-hex digest of the parts, for deterministic message ids. */
export function shortHash(parts: unknown[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 24)
}
