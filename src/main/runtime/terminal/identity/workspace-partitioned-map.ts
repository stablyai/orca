// Persistent structurally-shared ReadonlyMap partitioned by workspace/share bucket.
// Only touched buckets are rebuilt on patch; unchanged buckets keep their exact Map identity.

import {
  applyBucketReplacementsToBacking,
  applySlotReplacementToBacking,
  buildInsertedBuckets,
  findKeyInBucket,
  getFromHistoryNode,
  hasInHistoryNode,
  materializeHistoryNode,
  type ABSENT,
  type BucketOrderKey,
  type HeadBacking,
  type MaterializedState,
  type PartitionedMapNode,
  type UndoDelta,
  type WorkspaceMapBucket
} from './workspace-partitioned-map-history'

export type { BucketOrderKey, WorkspaceMapBucket }

/**
 * Copy-on-write ReadonlyMap backed by per-workspace buckets in canonical order.
 * Head snapshots get O(1) Map lookups; patching one workspace copies only that workspace's bucket
 * and mints a fresh map identity so WeakMap caches invalidate automatically.
 */
export class WorkspacePartitionedMap<V> implements ReadonlyMap<string, V> {
  readonly size: number
  private readonly node: PartitionedMapNode<V>

  private constructor(size: number, backing: HeadBacking<V>) {
    this.size = size
    this.node = { backing, deltaToNext: null, materialized: null }
  }

  static empty<V>(): WorkspacePartitionedMap<V> {
    return new WorkspacePartitionedMap<V>(0, {
      flat: new Map(),
      buckets: [],
      bucketSlotByKey: new Map(),
      keyToBucket: new Map()
    })
  }

  /** Build from ordered buckets (one bucket per share slot); preserves exact slot and entry order. */
  static fromBuckets<V>(buckets: readonly WorkspaceMapBucket<V>[]): WorkspacePartitionedMap<V> {
    const flat = new Map<string, V>()
    const storedBuckets: WorkspaceMapBucket<V>[] = []
    const bucketSlotByKey = new Map<string, number>()
    const keyToBucket = new Map<string, string>()
    for (let slot = 0; slot < buckets.length; slot++) {
      const bucket = buckets[slot]!
      storedBuckets.push(bucket)
      bucketSlotByKey.set(bucket.bucketKey, slot)
      for (const [key, value] of bucket.entries) {
        flat.set(key, value)
        keyToBucket.set(key, bucket.bucketKey)
      }
    }
    return new WorkspacePartitionedMap<V>(flat.size, {
      flat,
      buckets: storedBuckets,
      bucketSlotByKey,
      keyToBucket
    })
  }

  /**
   * Build from ordered entries grouped into contiguous runs by `bucketKeyOf`.
   * Non-contiguous repeats (e.g. spilled shares) get distinct bucket keys to keep exact order.
   */
  static fromEntries<V>(
    entries: Iterable<readonly [string, V]>,
    bucketKeyOf: (key: string, value: V) => string
  ): WorkspacePartitionedMap<V> {
    const flat = new Map<string, V>()
    const buckets: WorkspaceMapBucket<V>[] = []
    const bucketSlotByKey = new Map<string, number>()
    const keyToBucket = new Map<string, string>()
    const seenBaseCounts = new Map<string, number>()
    let currentBase: string | null = null
    let currentBucketKey: string | null = null
    let currentEntries: Map<string, V> | null = null
    for (const [key, value] of entries) {
      const base = bucketKeyOf(key, value)
      if (base !== currentBase) {
        if (currentBucketKey !== null && currentEntries !== null) {
          bucketSlotByKey.set(currentBucketKey, buckets.length)
          buckets.push({ bucketKey: currentBucketKey, entries: currentEntries })
        }
        const runCount = seenBaseCounts.get(base) ?? 0
        seenBaseCounts.set(base, runCount + 1)
        currentBase = base
        currentBucketKey = runCount === 0 ? base : `${base}\0run#${runCount}`
        currentEntries = new Map<string, V>()
      }
      flat.set(key, value)
      currentEntries!.set(key, value)
      keyToBucket.set(key, currentBucketKey!)
    }
    if (currentBucketKey !== null && currentEntries !== null) {
      bucketSlotByKey.set(currentBucketKey, buckets.length)
      buckets.push({ bucketKey: currentBucketKey, entries: currentEntries })
    }
    return new WorkspacePartitionedMap<V>(flat.size, {
      flat,
      buckets,
      bucketSlotByKey,
      keyToBucket
    })
  }

  /** True if `workspaceKey` has a single contiguous bucket (no spilled second run). */
  hasSingleBucket(workspaceKey: string): boolean {
    const slots = this.node.backing?.bucketSlotByKey ?? this.ensureMaterialized().bucketSlotByKey
    return slots.has(workspaceKey) && !slots.has(`${workspaceKey}\0run#1`)
  }

  /** Returns the immutable entries Map for `bucketKey` (preserves identity across unrelated patches). */
  bucketEntries(bucketKey: string): ReadonlyMap<string, V> | undefined {
    const backing = this.node.backing
    if (backing) {
      const slot = backing.bucketSlotByKey.get(bucketKey)
      return slot !== undefined ? backing.buckets[slot]?.entries : undefined
    }
    const mat = this.ensureMaterialized()
    const slot = mat.bucketSlotByKey.get(bucketKey)
    return slot !== undefined ? mat.buckets[slot]?.entries : undefined
  }

  bucketKeyOf(key: string): string | undefined {
    if (this.node.backing) {
      return this.node.backing.keyToBucket.get(key)
    }
    for (const bucket of this.ensureMaterialized().buckets) {
      if (bucket.entries.has(key)) {
        return bucket.bucketKey
      }
    }
    return undefined
  }

  /** Canonical `(slot, indexInBucket)` order key in O(bucketSize) without scanning the whole map. */
  orderKeyOf(key: string): BucketOrderKey | null {
    const backing = this.node.backing
    if (backing) {
      const bucketKey = backing.keyToBucket.get(key)
      const slot = bucketKey !== undefined ? backing.bucketSlotByKey.get(bucketKey) : undefined
      if (slot === undefined) {
        return null
      }
      return findKeyInBucket(backing.buckets[slot]!.entries, slot, key)
    }
    const mat = this.ensureMaterialized()
    for (let slot = 0; slot < mat.buckets.length; slot++) {
      const found = findKeyInBucket(mat.buckets[slot]!.entries, slot, key)
      if (found) {
        return found
      }
    }
    return null
  }

  /** Replace touched buckets in O(touched keys), leaving all other buckets identical. */
  patchBuckets(
    replacements: ReadonlyMap<string, ReadonlyMap<string, V>>
  ): WorkspacePartitionedMap<V> {
    if (replacements.size === 0) {
      return this
    }
    const backing = this.node.backing
    if (!backing) {
      return this.cloneHead().patchBuckets(replacements)
    }
    const { undoFlat, undoBuckets, prevBucketCount } = applyBucketReplacementsToBacking(
      backing,
      replacements
    )
    return this.advanceHead(backing, undoFlat, undoBuckets, prevBucketCount)
  }

  /** Replace a single bucket by numeric slot (for share-indexed maps like paneFacts). */
  replaceSlot(
    slot: number,
    entries: readonly (readonly [string, V])[]
  ): WorkspacePartitionedMap<V> {
    const backing = this.node.backing
    if (!backing) {
      return this.cloneHead().replaceSlot(slot, entries)
    }
    const applied = applySlotReplacementToBacking(backing, slot, entries)
    if (!applied) {
      return this
    }
    return this.advanceHead(backing, applied.undoFlat, applied.undoBuckets, applied.prevBucketCount)
  }

  /** Remove one or more slots while keeping surviving buckets' entries Maps identical. */
  removeSlots(slotsToRemove: ReadonlySet<number>): WorkspacePartitionedMap<V> {
    if (slotsToRemove.size === 0) {
      return this
    }
    const source = this.node.backing?.buckets ?? this.ensureMaterialized().buckets
    const nextBuckets: WorkspaceMapBucket<V>[] = []
    for (let slot = 0; slot < source.length; slot++) {
      if (!slotsToRemove.has(slot)) {
        nextBuckets.push({ bucketKey: String(nextBuckets.length), entries: source[slot]!.entries })
      }
    }
    return WorkspacePartitionedMap.fromBuckets(nextBuckets)
  }

  /** Insert one or more buckets at pre-insertion slot offsets while keeping surviving buckets' entries Maps identical. */
  insertSlots(
    insertions: readonly { slot: number; entries: readonly (readonly [string, V])[] }[]
  ): WorkspacePartitionedMap<V> {
    if (insertions.length === 0) {
      return this
    }
    const source = this.node.backing?.buckets ?? this.ensureMaterialized().buckets
    return WorkspacePartitionedMap.fromBuckets(buildInsertedBuckets(source, insertions))
  }

  /** Delete one key from its owning bucket in O(bucketSize), preserving all other buckets. */
  deleteKey(key: string): WorkspacePartitionedMap<V> | null {
    if (!this.has(key)) {
      return null
    }
    const backing = this.node.backing
    if (!backing) {
      return this.cloneHead().deleteKey(key)
    }
    const bucketKey = backing.keyToBucket.get(key)
    const slot = bucketKey !== undefined ? backing.bucketSlotByKey.get(bucketKey) : undefined
    if (bucketKey === undefined || slot === undefined) {
      return null
    }
    const nextEntries = new Map(backing.buckets[slot]!.entries)
    nextEntries.delete(key)
    return this.patchBuckets(new Map([[bucketKey, nextEntries]]))
  }

  get(key: string): V | undefined {
    if (this.node.backing) {
      return this.node.backing.flat.get(key)
    }
    return this.node.materialized
      ? this.node.materialized.flat.get(key)
      : getFromHistoryNode(this.node, key)
  }

  has(key: string): boolean {
    if (this.node.backing) {
      return this.node.backing.flat.has(key)
    }
    return this.node.materialized
      ? this.node.materialized.flat.has(key)
      : hasInHistoryNode(this.node, key)
  }

  forEach(
    callbackfn: (value: V, key: string, map: ReadonlyMap<string, V>) => void,
    thisArg?: unknown
  ): void {
    const buckets = this.currentBuckets()
    for (let i = 0; i < buckets.length; i++) {
      for (const [key, value] of buckets[i]!.entries) {
        callbackfn.call(thisArg, value, key, this)
      }
    }
  }

  *entries(): MapIterator<[string, V]> {
    const buckets = this.currentBuckets()
    for (let i = 0; i < buckets.length; i++) {
      for (const entry of buckets[i]!.entries) {
        yield entry
      }
    }
  }

  *keys(): MapIterator<string> {
    const buckets = this.currentBuckets()
    for (let i = 0; i < buckets.length; i++) {
      for (const key of buckets[i]!.entries.keys()) {
        yield key
      }
    }
  }

  *values(): MapIterator<V> {
    const buckets = this.currentBuckets()
    for (let i = 0; i < buckets.length; i++) {
      for (const value of buckets[i]!.entries.values()) {
        yield value
      }
    }
  }

  [Symbol.iterator](): MapIterator<[string, V]> {
    return this.entries()
  }

  readonly [Symbol.toStringTag] = 'Map'

  private advanceHead(
    backing: HeadBacking<V>,
    undoFlat: Map<string, V | typeof ABSENT>,
    undoBuckets: Map<number, WorkspaceMapBucket<V> | typeof ABSENT>,
    prevBucketCount: number
  ): WorkspacePartitionedMap<V> {
    const next = new WorkspacePartitionedMap<V>(backing.flat.size, backing)
    this.node.backing = null
    const delta: UndoDelta<V> = { next: next.node, undoFlat, undoBuckets, prevBucketCount }
    this.node.deltaToNext = delta
    return next
  }

  private currentBuckets(): readonly WorkspaceMapBucket<V>[] {
    return this.node.backing?.buckets ?? this.ensureMaterialized().buckets
  }

  private cloneHead(): WorkspacePartitionedMap<V> {
    return WorkspacePartitionedMap.fromBuckets(this.ensureMaterialized().buckets)
  }

  private ensureMaterialized(): MaterializedState<V> {
    return materializeHistoryNode(this.node)
  }
}
