// Lazily allocated fixed 64 KB bitset preventing evicted historical runs from reviving.
const FILTER_BITS = 1 << 19
const FILTER_MASK = FILTER_BITS - 1
const FILTER_HASHES = 7

function hashPart(seed: number, value: string, prime: number): number {
  let hash = seed
  for (let i = 0; i < value.length; i++) {
    hash = Math.imul(hash ^ value.charCodeAt(i), prime)
  }
  return hash >>> 0
}

function hashTaskRun(id: string, run: string): [number, number] {
  const h1 = hashPart(hashPart(0x811c9dc5, id, 0x01000193) ^ 0xff, run, 0x01000193)
  const h2 = (hashPart(hashPart(0x9e3779b1, id, 0x85ebca6b) ^ 0xff, run, 0x85ebca6b) | 1) >>> 0
  return [h1, h2]
}

export class ClaudeEvictedTaskRunFilter {
  private bits: Uint32Array | null = null

  record(id: string, run: string): void {
    const bits = (this.bits ??= new Uint32Array(FILTER_BITS >>> 5))
    const [h1, h2] = hashTaskRun(id, run)
    for (let i = 0; i < FILTER_HASHES; i++) {
      const bit = (h1 + Math.imul(i, h2)) & FILTER_MASK
      bits[bit >>> 5] |= 1 << (bit & 31)
    }
  }

  has(id: string, run: string): boolean {
    const bits = this.bits
    if (!bits) {
      return false
    }
    const [h1, h2] = hashTaskRun(id, run)
    for (let i = 0; i < FILTER_HASHES; i++) {
      const bit = (h1 + Math.imul(i, h2)) & FILTER_MASK
      if ((bits[bit >>> 5] & (1 << (bit & 31))) === 0) {
        return false
      }
    }
    return true
  }

  clear(): void {
    this.bits = null
  }
}
