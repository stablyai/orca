const CHUNK_BITS = 5
const CHUNK_SIZE = 1 << CHUNK_BITS
const CHUNK_MASK = CHUNK_SIZE - 1

const MISSING = Symbol('chunked-snapshot-missing')
const SNAPSHOT_TARGET: Record<PropertyKey, unknown> = {}
const propertyIsEnumerable = Object.prototype.propertyIsEnumerable

export type SnapshotKey = string | symbol

type SnapshotInternals = {
  readonly owner: symbol
  readonly chunks: readonly (readonly unknown[])[]
  readonly extraKeys: ReadonlyMap<SnapshotKey, unknown> | null
  readonly missingCount: number
}

const snapshotRegistry = new WeakMap<object, SnapshotInternals>()

let activeOwner: symbol | null = null
let activeDeps: Set<SnapshotKey> | null = null
let activeWildcard = false

function ownEnumerableEntries(
  source: Record<SnapshotKey, unknown>
): readonly (readonly [SnapshotKey, unknown])[] {
  const entries: [SnapshotKey, unknown][] = Object.keys(source).map((k) => [k, source[k]])
  for (const key of Object.getOwnPropertySymbols(source)) {
    if (propertyIsEnumerable.call(source, key)) {
      entries.push([key, source[key]])
    }
  }
  return entries
}

function readOnlyDescriptor(value: unknown): PropertyDescriptor {
  return { value, writable: false, enumerable: true, configurable: true }
}

export type SnapshotTransition<T extends object> = {
  readonly snapshot: T
  readonly changedKeys: readonly SnapshotKey[]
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
  private readonly slotToKey: SnapshotKey[] = []
  private readonly numChunks: number

  constructor(initialRecord: T) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: T extends object and is read via own enumerable property APIs.
    const entries = ownEnumerableEntries(initialRecord as Record<SnapshotKey, unknown>)
    for (let i = 0; i < entries.length; i += 1) {
      this.keyToSlot.set(entries[i][0], i)
      this.slotToKey.push(entries[i][0])
    }
    this.numChunks = Math.ceil(this.slotToKey.length / CHUNK_SIZE)
  }

  createInitial(initialRecord: T): T {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: T extends object and is indexed by keys captured in constructor.
    const record = initialRecord as Record<SnapshotKey, unknown>
    const chunks: unknown[][] = []
    for (let c = 0; c < this.numChunks; c += 1) {
      const start = c * CHUNK_SIZE
      const end = Math.min(start + CHUNK_SIZE, this.slotToKey.length)
      const chunk: unknown[] = []
      for (let i = start; i < end; i += 1) {
        chunk.push(record[this.slotToKey[i]])
      }
      chunks.push(chunk)
    }
    return this.wrapSnapshot(chunks, null, 0)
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
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: caller guarantees partial is a non-null object.
    const entries = ownEnumerableEntries(partial as Record<SnapshotKey, unknown>)
    if (entries.length === 0) {
      return null
    }
    const changedKeys: SnapshotKey[] = []
    let nextChunks: unknown[][] | null = null
    let nextExtra: Map<SnapshotKey, unknown> | null = null
    let nextMissingCount = current.missingCount
    for (let i = 0; i < entries.length; i += 1) {
      const [key, value] = entries[i]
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
          nextMissingCount -= 1
        }
        changedKeys.push(key)
      } else {
        const activeExtra = nextExtra ?? current.extraKeys
        if (activeExtra?.has(key) && Object.is(activeExtra.get(key), value)) {
          continue
        }
        nextExtra ??= current.extraKeys ? new Map(current.extraKeys) : new Map()
        nextExtra.set(key, value)
        changedKeys.push(key)
      }
    }
    if (changedKeys.length === 0) {
      return null
    }
    return {
      snapshot: this.wrapSnapshot(
        nextChunks ?? current.chunks,
        nextExtra ?? current.extraKeys,
        nextMissingCount
      ),
      changedKeys
    }
  }

  replaceWith(currentProxy: T, nextRecord: T): SnapshotTransition<T> | null {
    const current = this.internalsOf(currentProxy)
    const existing = snapshotRegistry.get(nextRecord)
    if (existing && existing.owner === this.owner) {
      const changedKeys = this.diffInternals(current, existing)
      return changedKeys.length === 0 ? null : { snapshot: nextRecord, changedKeys }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: caller guarantees nextRecord is a non-null object.
    const entries = ownEnumerableEntries(nextRecord as Record<SnapshotKey, unknown>)
    const nextChunks: unknown[][] = Array.from({ length: this.numChunks }, (_, c) =>
      Array.from(
        { length: Math.min(CHUNK_SIZE, this.slotToKey.length - c * CHUNK_SIZE) },
        () => MISSING
      )
    )
    let nextMissingCount = this.slotToKey.length
    let nextExtra: Map<SnapshotKey, unknown> | null = null
    for (let i = 0; i < entries.length; i += 1) {
      const [key, value] = entries[i]
      const slot = this.keyToSlot.get(key)
      if (slot !== undefined) {
        const ci = slot >> CHUNK_BITS
        const oi = slot & CHUNK_MASK
        if (nextChunks[ci][oi] === MISSING) {
          nextMissingCount -= 1
        }
        nextChunks[ci][oi] = value
      } else {
        nextExtra ??= new Map()
        nextExtra.set(key, value)
      }
    }
    for (let c = 0; c < this.numChunks; c += 1) {
      const prevChunk = current.chunks[c]
      if (prevChunk.every((val, oi) => Object.is(val, nextChunks[c][oi]))) {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: published chunks are immutable.
        nextChunks[c] = prevChunk as unknown[]
      }
    }
    const changedKeys = this.diffInternals(current, {
      owner: this.owner,
      chunks: nextChunks,
      extraKeys: nextExtra,
      missingCount: nextMissingCount
    })
    return changedKeys.length === 0
      ? null
      : { snapshot: this.wrapSnapshot(nextChunks, nextExtra, nextMissingCount), changedKeys }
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
    missingCount: number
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
        if (missingCount === 0 && extraKeys === null) {
          return slotToKey.slice()
        }
        const strings: string[] = []
        const symbols: symbol[] = []
        const push = (k: SnapshotKey): void => {
          if (typeof k === 'symbol') {
            symbols.push(k)
          } else {
            strings.push(k)
          }
        }
        for (let i = 0; i < slotToKey.length; i += 1) {
          if (chunks[i >> CHUNK_BITS][i & CHUNK_MASK] !== MISSING) {
            push(slotToKey[i])
          }
        }
        extraKeys?.forEach((_, k) => push(k))
        return [...strings, ...symbols]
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
    snapshotRegistry.set(proxy, { owner, chunks, extraKeys, missingCount })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Proxy presents every own enumerable key of T.
    return proxy as unknown as T
  }
}
