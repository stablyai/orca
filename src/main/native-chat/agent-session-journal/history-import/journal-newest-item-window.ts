import type { JournalReplacementItem } from '../context-epochs/journal-epoch-replacement'

/** Keep newest whole items within budget, retaining at least the latest item. */
export function createNewestItemWindow(maxBytes: number) {
  const entries = new Map<string, { item: JournalReplacementItem; bytes: number }>()
  const ranks: number[] = []
  let bytes = 0,
    reserved = 0,
    sequence = 0
  const trim = () => {
    while (bytes + reserved > maxBytes && entries.size > 1) {
      const key = ranks.length > 0 ? String(removeOldestRank()) : entries.keys().next().value!
      const entry = entries.get(key)!
      bytes -= entry.bytes
      entries.delete(key)
    }
  }
  const store = (key: string, item: JournalReplacementItem, extraBytes = 0) => {
    bytes -= entries.get(key)?.bytes ?? 0
    entries.delete(key)
    const itemBytes = Buffer.byteLength(JSON.stringify(item)) + extraBytes
    entries.set(key, { item, bytes: itemBytes })
    bytes += itemBytes
    trim()
  }
  function removeOldestRank(): number {
    const oldest = ranks[0]!
    const tail = ranks.pop()!
    let index = 0
    while (index * 2 + 1 < ranks.length) {
      let child = index * 2 + 1
      if (child + 1 < ranks.length && ranks[child + 1]! < ranks[child]!) {
        child += 1
      }
      if (ranks[child]! >= tail) {
        break
      }
      ranks[index] = ranks[child]!
      index = child
    }
    if (ranks.length > 0) {
      ranks[index] = tail
    }
    return oldest
  }
  return {
    push: (item: JournalReplacementItem) => store(`#${sequence++}`, item),
    // Ranked callers supply a unique rank per item and may visit it in any order.
    pushRanked(rank: number, item: JournalReplacementItem) {
      let index = ranks.length
      ranks.push(rank)
      while (index > 0) {
        const parent = (index - 1) >> 1
        if (ranks[parent]! <= rank) {
          break
        }
        ranks[index] = ranks[parent]!
        index = parent
      }
      ranks[index] = rank
      store(String(rank), item)
    },
    upsert: (key: string, item: JournalReplacementItem, extraBytes = 0) =>
      store(key, item, Buffer.byteLength(key) + extraBytes),
    get: (key: string) => entries.get(key)?.item,
    reserve: (value: number) => {
      reserved = value
      trim()
    },
    items: () =>
      ranks.length > 0
        ? [...ranks].sort((a, b) => a - b).map((rank) => entries.get(String(rank))!.item)
        : [...entries.values()].map(({ item }) => item)
  }
}
