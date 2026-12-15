import { createHash } from 'node:crypto'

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
    const digest = createHash('sha256').update(id).digest()
    for (let offset = 0; offset < digest.length; offset += 4) {
      const hash = digest.readUInt32LE(offset)
      const index = (hash >>> 5) % filter.length
      const mask = 1 << (hash & 31)
      if (write) {
        filter[index] |= mask
      } else if (!(filter[index] & mask)) {
        return false
      }
    }
    return true
  }
}
