// Events older than the full records, kept for a day as 8-byte hashes: a day of keys as strings
// would not fit in an object's memory. One open-addressed table per hour, so a whole hour expires
// at once.
const HOUR_MS = 3_600_000
const INITIAL_SLOTS = 1024

class HashTable {
  slots: BigUint64Array<ArrayBuffer>
  size = 0

  constructor(slots = new BigUint64Array(new ArrayBuffer(INITIAL_SLOTS * 8))) {
    this.slots = slots
    for (const value of slots) {
      this.size += value === 0n ? 0 : 1
    }
  }

  private find(hash: bigint): number {
    const mask = this.slots.length - 1
    let index = Number(hash & BigInt(mask))
    while (this.slots[index] !== 0n && this.slots[index] !== hash) {
      index = (index + 1) & mask
    }
    return index
  }

  has(hash: bigint): boolean {
    return this.slots[this.find(hash)] === hash
  }

  add(hash: bigint): void {
    if ((this.size + 1) * 2 > this.slots.length) {
      const old = this.slots
      this.slots = new BigUint64Array(old.length * 2)
      for (const value of old) {
        if (value !== 0n) {
          this.slots[this.find(value)] = value
        }
      }
    }
    const index = this.find(hash)
    if (this.slots[index] === 0n) {
      this.slots[index] = hash
      this.size++
    }
  }
}

// An event key is 32 hex characters of a SHA-256. Zero marks an empty slot.
function hashOf(eventKey: string): bigint {
  return BigInt(`0x${eventKey.slice(0, 16)}`) || 1n
}

export class SeenEvents {
  private readonly hours = new Map<number, HashTable>()
  private readonly changed = new Set<number>()

  add(eventKey: string, createdAt: number): void {
    const hour = Math.floor(createdAt / HOUR_MS)
    let table = this.hours.get(hour)
    if (!table) {
      table = new HashTable()
      this.hours.set(hour, table)
    }
    table.add(hashOf(eventKey))
    this.changed.add(hour)
  }

  has(eventKey: string): boolean {
    const hash = hashOf(eventKey)
    for (const table of this.hours.values()) {
      if (table.has(hash)) {
        return true
      }
    }
    return false
  }

  // Forgets whole hours older than the cutoff; returns the oldest hour kept.
  forgetBefore(cutoff: number): number {
    const oldest = Math.floor(cutoff / HOUR_MS)
    for (const hour of this.hours.keys()) {
      if (hour < oldest) {
        this.hours.delete(hour)
        this.changed.delete(hour)
      }
    }
    return oldest
  }

  takeChanged(): { hour: number; body: ArrayBuffer }[] {
    const rows = [...this.changed].map((hour) => ({
      hour,
      body: this.hours.get(hour)!.slots.buffer
    }))
    this.changed.clear()
    return rows
  }

  load(hour: number, body: ArrayBuffer): void {
    this.hours.set(hour, new HashTable(new BigUint64Array(body)))
  }
}
