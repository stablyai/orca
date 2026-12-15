// Reverse-delta history lookup and lazy materialization for historical WorkspacePartitionedMap snapshots.

export const ABSENT = Symbol('WorkspacePartitionedMap.ABSENT')

export type WorkspaceMapBucket<V> = {
  readonly bucketKey: string
  readonly entries: ReadonlyMap<string, V>
}

export type HeadBacking<V> = {
  readonly flat: Map<string, V>
  readonly buckets: WorkspaceMapBucket<V>[]
  readonly bucketSlotByKey: Map<string, number>
  readonly keyToBucket: Map<string, string>
}

export type MaterializedState<V> = {
  readonly flat: ReadonlyMap<string, V>
  readonly buckets: readonly WorkspaceMapBucket<V>[]
  readonly bucketSlotByKey: ReadonlyMap<string, number>
}

export type UndoDelta<V> = {
  readonly next: PartitionedMapNode<V>
  readonly undoFlat: ReadonlyMap<string, V | typeof ABSENT>
  readonly undoBuckets: ReadonlyMap<number, WorkspaceMapBucket<V> | typeof ABSENT>
  readonly prevBucketCount: number
}

export type PartitionedMapNode<V> = {
  backing: HeadBacking<V> | null
  deltaToNext: UndoDelta<V> | null
  materialized: MaterializedState<V> | null
}

const MAX_UNDO_CHAIN_DEPTH = 16

export function materializeHistoryNode<V>(node: PartitionedMapNode<V>): MaterializedState<V> {
  if (node.materialized) {
    return node.materialized
  }
  const chain: UndoDelta<V>[] = []
  let cursor: PartitionedMapNode<V> = node
  while (cursor.backing === null && cursor.materialized === null) {
    const delta = cursor.deltaToNext!
    chain.push(delta)
    cursor = delta.next
  }
  const baseBuckets = cursor.backing ? cursor.backing.buckets : cursor.materialized!.buckets
  const buckets = [...baseBuckets]
  for (let i = chain.length - 1; i >= 0; i--) {
    const delta = chain[i]!
    buckets.length = delta.prevBucketCount
    for (const [slot, prevBucket] of delta.undoBuckets) {
      if (prevBucket !== ABSENT && slot < buckets.length) {
        buckets[slot] = prevBucket
      }
    }
  }
  const flat = new Map<string, V>()
  const bucketSlotByKey = new Map<string, number>()
  for (let slot = 0; slot < buckets.length; slot++) {
    const bucket = buckets[slot]!
    bucketSlotByKey.set(bucket.bucketKey, slot)
    for (const [key, value] of bucket.entries) {
      flat.set(key, value)
    }
  }
  node.materialized = { flat, buckets, bucketSlotByKey }
  node.deltaToNext = null
  return node.materialized
}

export function getFromHistoryNode<V>(node: PartitionedMapNode<V>, key: string): V | undefined {
  let cursor: PartitionedMapNode<V> = node
  let steps = 0
  while (cursor.backing === null) {
    if (cursor.materialized) {
      return cursor.materialized.flat.get(key)
    }
    const delta = cursor.deltaToNext!
    if (delta.undoFlat.has(key)) {
      const value = delta.undoFlat.get(key)
      return value === ABSENT ? undefined : value
    }
    cursor = delta.next
    steps += 1
    if (steps > MAX_UNDO_CHAIN_DEPTH) {
      return materializeHistoryNode(node).flat.get(key)
    }
  }
  return cursor.backing.flat.get(key)
}

export type BucketOrderKey = {
  readonly slot: number
  readonly index: number
}

export function findKeyInBucket<V>(
  entries: ReadonlyMap<string, V>,
  slot: number,
  key: string
): BucketOrderKey | null {
  if (!entries.has(key)) {
    return null
  }
  let index = 0
  for (const candidate of entries.keys()) {
    if (candidate === key) {
      return { slot, index }
    }
    index += 1
  }
  return null
}

export function applyBucketReplacementsToBacking<V>(
  backing: HeadBacking<V>,
  replacements: ReadonlyMap<string, ReadonlyMap<string, V>>
): {
  undoFlat: Map<string, V | typeof ABSENT>
  undoBuckets: Map<number, WorkspaceMapBucket<V> | typeof ABSENT>
  prevBucketCount: number
} {
  const undoFlat = new Map<string, V | typeof ABSENT>()
  const undoBuckets = new Map<number, WorkspaceMapBucket<V> | typeof ABSENT>()
  const prevBucketCount = backing.buckets.length
  for (const [bucketKey, nextEntries] of replacements) {
    let slot = backing.bucketSlotByKey.get(bucketKey)
    if (slot === undefined) {
      slot = backing.buckets.length
      undoBuckets.set(slot, ABSENT)
      backing.bucketSlotByKey.set(bucketKey, slot)
      backing.buckets.push({ bucketKey, entries: nextEntries })
    } else {
      const prevBucket = backing.buckets[slot]!
      if (!undoBuckets.has(slot)) {
        undoBuckets.set(slot, prevBucket)
      }
      for (const [oldKey, oldValue] of prevBucket.entries) {
        if (!undoFlat.has(oldKey)) {
          undoFlat.set(oldKey, oldValue)
        }
        if (!nextEntries.has(oldKey) && backing.keyToBucket.get(oldKey) === bucketKey) {
          backing.flat.delete(oldKey)
          backing.keyToBucket.delete(oldKey)
        }
      }
      backing.buckets[slot] = { bucketKey, entries: nextEntries }
    }
    for (const [newKey, newValue] of nextEntries) {
      if (!undoFlat.has(newKey)) {
        undoFlat.set(newKey, backing.flat.has(newKey) ? backing.flat.get(newKey)! : ABSENT)
      }
      backing.flat.set(newKey, newValue)
      backing.keyToBucket.set(newKey, bucketKey)
    }
  }
  return { undoFlat, undoBuckets, prevBucketCount }
}

export function applySlotReplacementToBacking<V>(
  backing: HeadBacking<V>,
  slot: number,
  entries: readonly (readonly [string, V])[]
): {
  undoFlat: Map<string, V | typeof ABSENT>
  undoBuckets: Map<number, WorkspaceMapBucket<V> | typeof ABSENT>
  prevBucketCount: number
} | null {
  const prevBucket = backing.buckets[slot]
  if (!prevBucket) {
    return null
  }
  const nextEntries = new Map<string, V>(entries)
  const undoFlat = new Map<string, V | typeof ABSENT>()
  const undoBuckets = new Map<number, WorkspaceMapBucket<V> | typeof ABSENT>([[slot, prevBucket]])
  const prevBucketCount = backing.buckets.length
  for (const [oldKey, oldValue] of prevBucket.entries) {
    undoFlat.set(oldKey, oldValue)
    if (!nextEntries.has(oldKey) && backing.keyToBucket.get(oldKey) === prevBucket.bucketKey) {
      backing.flat.delete(oldKey)
      backing.keyToBucket.delete(oldKey)
    }
  }
  for (const [newKey, newValue] of nextEntries) {
    if (!undoFlat.has(newKey)) {
      undoFlat.set(newKey, backing.flat.has(newKey) ? backing.flat.get(newKey)! : ABSENT)
    }
    backing.flat.set(newKey, newValue)
    backing.keyToBucket.set(newKey, prevBucket.bucketKey)
  }
  backing.buckets[slot] = { bucketKey: prevBucket.bucketKey, entries: nextEntries }
  return { undoFlat, undoBuckets, prevBucketCount }
}

export function hasInHistoryNode<V>(node: PartitionedMapNode<V>, key: string): boolean {
  let cursor: PartitionedMapNode<V> = node
  let steps = 0
  while (cursor.backing === null) {
    if (cursor.materialized) {
      return cursor.materialized.flat.has(key)
    }
    const delta = cursor.deltaToNext!
    if (delta.undoFlat.has(key)) {
      return delta.undoFlat.get(key) !== ABSENT
    }
    cursor = delta.next
    steps += 1
    if (steps > MAX_UNDO_CHAIN_DEPTH) {
      return materializeHistoryNode(node).flat.has(key)
    }
  }
  return cursor.backing.flat.has(key)
}

export function buildInsertedBuckets<V>(
  source: readonly WorkspaceMapBucket<V>[],
  insertions: readonly { slot: number; entries: readonly (readonly [string, V])[] }[]
): WorkspaceMapBucket<V>[] {
  const bySlot = new Map<number, (readonly (readonly [string, V])[])[]>()
  for (const { slot, entries } of insertions) {
    const list = bySlot.get(slot)
    if (list) {
      list.push(entries)
    } else {
      bySlot.set(slot, [entries])
    }
  }
  const nextBuckets: WorkspaceMapBucket<V>[] = []
  for (let slot = 0; slot <= source.length; slot++) {
    const added = bySlot.get(slot)
    if (added) {
      for (const entries of added) {
        nextBuckets.push({ bucketKey: String(nextBuckets.length), entries: new Map(entries) })
      }
    }
    if (slot < source.length) {
      nextBuckets.push({ bucketKey: String(nextBuckets.length), entries: source[slot]!.entries })
    }
  }
  return nextBuckets
}
