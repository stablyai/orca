import {
  insertKeyInOrder,
  materializeOwnEnumerable,
  readOnlyDescriptor,
  sameKeyOrder,
  type SnapshotKey
} from './snapshot-properties'

export { materializeOwnEnumerable, type SnapshotKey }

const CHUNK_BITS = 5
const CHUNK_SIZE = 1 << CHUNK_BITS
const CHUNK_MASK = CHUNK_SIZE - 1

const MISSING = Symbol('chunked-snapshot-missing')
const SNAPSHOT_TARGET: Record<PropertyKey, unknown> = {}

type SnapshotInternals = {
  readonly owner: symbol
  readonly chunks: readonly (readonly unknown[])[]
  readonly extraKeys: ReadonlyMap<SnapshotKey, unknown> | null
  readonly keyOrder: readonly SnapshotKey[] | null
}

const snapshotRegistry = new WeakMap<object, SnapshotInternals>()

let activeOwner: symbol | null = null
let activeDeps: Set<SnapshotKey> | null = null
let activeWildcard = false

export function isManagedChunkedSnapshot(value: unknown): boolean {
  return value !== null && typeof value === 'object' && snapshotRegistry.has(value)
}

export type SnapshotTransition<T extends object> = {
  readonly snapshot: T
  readonly changedKeys: readonly SnapshotKey[]
  readonly orderChanged: boolean
}

export type TrackedReadResult<U> = {
  readonly result: U
  readonly deps: Set<SnapshotKey>
  readonly wildcard: boolean
}

/** Copy-on-write 32-slot chunked snapshot behind a read-only Proxy facade with per-read key tracking. */
export class ChunkedSnapshotTable<T extends object> {
  private readonly owner = Symbol('chunked-snapshot-owner')
  private readonly keyToSlot = new Map<SnapshotKey, number>()
  private readonly slotToKey: SnapshotKey[]
  private readonly numChunks: number

  private constructor(keys: SnapshotKey[]) {
    this.slotToKey = keys
    for (let i = 0; i < keys.length; i += 1) {
      this.keyToSlot.set(keys[i], i)
    }
    this.numChunks = Math.ceil(keys.length / CHUNK_SIZE)
  }

  static create<T extends object>(
    initialRecord: T
  ): { table: ChunkedSnapshotTable<T>; initial: T } {
    const materialized = materializeOwnEnumerable(initialRecord)
    const keys = Reflect.ownKeys(materialized)
    const table = new ChunkedSnapshotTable<T>(keys)
    const chunks: unknown[][] = []
    for (let c = 0; c < table.numChunks; c += 1) {
      const start = c * CHUNK_SIZE
      const end = Math.min(start + CHUNK_SIZE, keys.length)
      const chunk: unknown[] = []
      for (let i = start; i < end; i += 1) {
        chunk.push(materialized[keys[i]])
      }
      chunks.push(chunk)
    }
    return { table, initial: table.wrapSnapshot(chunks, null, null) }
  }

  trackRead<U>(snapshot: T, selector: (state: T) => U): TrackedReadResult<U> {
    const prevOwner = activeOwner
    const prevDeps = activeDeps
    const prevWildcard = activeWildcard
    const deps = new Set<SnapshotKey>()
    activeOwner = this.owner
    activeDeps = deps
    activeWildcard = false
    try {
      return { result: selector(snapshot), deps, wildcard: activeWildcard }
    } finally {
      activeOwner = prevOwner
      activeDeps = prevDeps
      activeWildcard = prevWildcard
    }
  }

  applyPartial(currentProxy: T, partial: Partial<T>): SnapshotTransition<T> | null {
    const current = this.internalsOf(currentProxy)
    const materialized = materializeOwnEnumerable(partial)
    const keys = Reflect.ownKeys(materialized)
    if (keys.length === 0) {
      return null
    }
    const changedKeys: SnapshotKey[] = []
    let nextChunks: unknown[][] | null = null
    let nextExtra: Map<SnapshotKey, unknown> | null = null
    let nextOrder: SnapshotKey[] | null = null

    for (let i = 0; i < keys.length; i += 1) {
      const key = keys[i]
      const value = materialized[key]
      const slot = this.keyToSlot.get(key)
      if (slot !== undefined) {
        const ci = slot >> CHUNK_BITS
        const oi = slot & CHUNK_MASK
        const prevVal = (nextChunks ? nextChunks[ci] : current.chunks[ci])[oi]
        if (prevVal !== MISSING && Object.is(prevVal, value)) {
          continue
        }
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: shallow copy of chunk pointers; touched chunks are cloned before mutation.
        nextChunks ??= current.chunks.slice() as unknown[][]
        if (nextChunks[ci] === current.chunks[ci]) {
          nextChunks[ci] = current.chunks[ci].slice()
        }
        nextChunks[ci][oi] = value
        if (prevVal === MISSING) {
          nextOrder ??= (current.keyOrder ?? this.slotToKey).slice()
          insertKeyInOrder(nextOrder, key)
        }
        changedKeys.push(key)
      } else {
        const activeExtra = nextExtra ?? current.extraKeys
        const existed = activeExtra?.has(key) ?? false
        if (existed && Object.is(activeExtra!.get(key), value)) {
          continue
        }
        nextExtra ??= current.extraKeys ? new Map(current.extraKeys) : new Map()
        nextExtra.set(key, value)
        if (!existed) {
          nextOrder ??= (current.keyOrder ?? this.slotToKey).slice()
          insertKeyInOrder(nextOrder, key)
        }
        changedKeys.push(key)
      }
    }
    if (changedKeys.length === 0) {
      return null
    }
    const canonicalOrder =
      nextOrder === null
        ? current.keyOrder
        : sameKeyOrder(nextOrder, this.slotToKey)
          ? null
          : nextOrder
    return {
      snapshot: this.wrapSnapshot(
        nextChunks ?? current.chunks,
        nextExtra ?? current.extraKeys,
        canonicalOrder
      ),
      changedKeys,
      orderChanged: nextOrder !== null
    }
  }

  replaceWith(currentProxy: T, nextRecord: T): SnapshotTransition<T> | null {
    const current = this.internalsOf(currentProxy)
    const existing = snapshotRegistry.get(nextRecord)
    if (existing && existing.owner === this.owner) {
      const changedKeys = this.diffInternals(current, existing)
      const orderChanged = !sameKeyOrder(
        current.keyOrder ?? this.slotToKey,
        existing.keyOrder ?? this.slotToKey
      )
      return changedKeys.length === 0 && !orderChanged
        ? null
        : { snapshot: nextRecord, changedKeys, orderChanged }
    }
    const materialized = materializeOwnEnumerable(nextRecord)
    const keys = Reflect.ownKeys(materialized)
    const nextChunks: unknown[][] = Array.from({ length: this.numChunks }, (_, c) =>
      Array.from(
        { length: Math.min(CHUNK_SIZE, this.slotToKey.length - c * CHUNK_SIZE) },
        () => MISSING
      )
    )
    let nextExtra: Map<SnapshotKey, unknown> | null = null
    for (let i = 0; i < keys.length; i += 1) {
      const key = keys[i]
      const slot = this.keyToSlot.get(key)
      if (slot !== undefined) {
        nextChunks[slot >> CHUNK_BITS][slot & CHUNK_MASK] = materialized[key]
      } else {
        nextExtra ??= new Map()
        nextExtra.set(key, materialized[key])
      }
    }
    for (let c = 0; c < this.numChunks; c += 1) {
      const prevChunk = current.chunks[c]
      if (prevChunk.every((val, oi) => Object.is(val, nextChunks[c][oi]))) {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: published chunks are immutable.
        nextChunks[c] = prevChunk as unknown[]
      }
    }
    const nextKeyOrder = sameKeyOrder(keys, this.slotToKey) ? null : keys
    const orderChanged = !sameKeyOrder(current.keyOrder ?? this.slotToKey, keys)
    const changedKeys = this.diffInternals(current, {
      owner: this.owner,
      chunks: nextChunks,
      extraKeys: nextExtra,
      keyOrder: nextKeyOrder
    })
    return changedKeys.length === 0 && !orderChanged
      ? null
      : {
          snapshot: this.wrapSnapshot(nextChunks, nextExtra, nextKeyOrder),
          changedKeys,
          orderChanged
        }
  }

  private internalsOf(proxy: T): SnapshotInternals {
    const internals = snapshotRegistry.get(proxy)
    if (!internals || internals.owner !== this.owner) {
      throw new TypeError('ChunkedSnapshotTable received a snapshot not owned by this store')
    }
    return internals
  }

  private diffInternals(prev: SnapshotInternals, next: SnapshotInternals): SnapshotKey[] {
    const changed: SnapshotKey[] = []
    for (let c = 0; c < this.numChunks; c += 1) {
      if (prev.chunks[c] === next.chunks[c]) {
        continue
      }
      const base = c * CHUNK_SIZE
      for (let oi = 0; oi < prev.chunks[c].length; oi += 1) {
        if (!Object.is(prev.chunks[c][oi], next.chunks[c][oi])) {
          changed.push(this.slotToKey[base + oi])
        }
      }
    }
    if (prev.extraKeys !== next.extraKeys) {
      prev.extraKeys?.forEach((prevVal, key) => {
        if (!next.extraKeys?.has(key) || !Object.is(prevVal, next.extraKeys.get(key))) {
          changed.push(key)
        }
      })
      next.extraKeys?.forEach((_, key) => {
        if (!prev.extraKeys?.has(key)) {
          changed.push(key)
        }
      })
    }
    return changed
  }

  private wrapSnapshot(
    chunks: readonly (readonly unknown[])[],
    extraKeys: ReadonlyMap<SnapshotKey, unknown> | null,
    keyOrder: readonly SnapshotKey[] | null
  ): T {
    const { owner, keyToSlot, slotToKey } = this
    const track = (prop: SnapshotKey): void => {
      if (activeOwner === owner && activeDeps !== null) {
        activeDeps.add(prop)
      }
    }
    const proxy = new Proxy(SNAPSHOT_TARGET, {
      get(_target, prop, receiver) {
        track(prop)
        const slot = keyToSlot.get(prop)
        if (slot !== undefined) {
          const val = chunks[slot >> CHUNK_BITS][slot & CHUNK_MASK]
          if (val !== MISSING) {
            return val
          }
        } else if (extraKeys?.has(prop)) {
          return extraKeys.get(prop)
        }
        return Reflect.get(Object.prototype, prop, receiver)
      },
      has(_target, prop) {
        track(prop)
        const slot = keyToSlot.get(prop)
        if (slot !== undefined) {
          return (
            chunks[slot >> CHUNK_BITS][slot & CHUNK_MASK] !== MISSING || prop in Object.prototype
          )
        }
        return (extraKeys?.has(prop) ?? false) || prop in Object.prototype
      },
      ownKeys() {
        if (activeOwner === owner && activeDeps !== null) {
          activeWildcard = true
        }
        return (keyOrder ?? slotToKey).slice()
      },
      getOwnPropertyDescriptor(_target, prop) {
        track(prop)
        const slot = keyToSlot.get(prop)
        if (slot !== undefined) {
          const val = chunks[slot >> CHUNK_BITS][slot & CHUNK_MASK]
          return val !== MISSING ? readOnlyDescriptor(val) : undefined
        }
        return extraKeys?.has(prop) ? readOnlyDescriptor(extraKeys.get(prop)) : undefined
      },
      set: () => false,
      defineProperty: () => false,
      deleteProperty: () => false,
      setPrototypeOf: () => false,
      preventExtensions: () => false,
      isExtensible: () => true,
      getPrototypeOf: () => Object.prototype
    })
    snapshotRegistry.set(proxy, { owner, chunks, extraKeys, keyOrder })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Proxy presents every own enumerable key of T.
    return proxy as unknown as T
  }
}
