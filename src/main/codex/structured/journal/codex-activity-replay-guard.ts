// MurmurHash3's fmix32 spreads the input bits before masking into the filter.
function mix32(value: number): number {
  value = Math.imul(value ^ (value >>> 16), 0x85ebca6b)
  value = Math.imul(value ^ (value >>> 13), 0xc2b2ae35)
  return value ^ (value >>> 16)
}

// Keep at most 256 IDs or 16 KiB of UTF-8. On overflow replace them with a 64 KiB Bloom filter.
// A collision can suppress a new hint under pressure, but no completed ID is forgotten.
export class CodexActivityReplayGuard {
  private readonly ids = new Set<string>()
  private bytes = 0
  private filter?: Uint32Array

  has(id: string): boolean {
    return this.filter ? this.probe(this.filter, id, false) : this.ids.has(id)
  }

  add(id: string): void {
    if (!this.filter) {
      if (this.ids.has(id)) {
        return
      }
      this.bytes += Buffer.byteLength(id)
      if (this.ids.size < 256 && this.bytes <= 16 * 1024) {
        this.ids.add(id)
        return
      }
      this.filter = new Uint32Array(16 * 1024)
      for (const saved of this.ids) {
        this.probe(this.filter, saved, true)
      }
      this.ids.clear()
    }
    this.probe(this.filter, id, true)
  }

  private probe(filter: Uint32Array, id: string, write: boolean): boolean {
    let first = 0x811c9dc5
    let second = 0x9e3779b9
    for (let i = 0; i < id.length; i++) {
      const code = id.charCodeAt(i)
      first = Math.imul(first ^ code, 0x01000193)
      second = Math.imul(second ^ code, 0x5bd1e995) ^ (second >>> 15)
    }
    const base = mix32(first)
    // An odd step visits distinct positions in the power-of-two bit array.
    const step = mix32(second) | 1
    const bitMask = filter.length * 32 - 1
    for (let i = 0; i < 8; i++) {
      const bit = (base + Math.imul(i, step)) & bitMask
      const index = bit >>> 5
      const mask = 1 << (bit & 31)
      if (write) {
        filter[index] |= mask
      } else if (!(filter[index] & mask)) {
        return false
      }
    }
    return true
  }
}
