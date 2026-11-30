// Bounded 1-at-a-time coalescing, LRU-cached, immediately cancellable batch lookup queue.

const MAX_CONCURRENT_BATCHES = 1

type SharedKeyLookup<TValue> = {
  /** `undefined` signals a transient error or cancellation; any other value is cached. */
  promise: Promise<TValue | undefined>
  resolve: (value: TValue | undefined) => void
  waiters: number
  dispatched: boolean
  cancelled: boolean
  batch: PendingBatch<TValue>
}

type PendingBatch<TValue> = {
  keys: string[]
  entries: Map<string, SharedKeyLookup<TValue>>
  liveEntries: number
  abort: AbortController
  run: () => void
}

export type CoalescedBatchState<TValue> = {
  cache: Map<string, TValue>
  inFlight: Map<string, SharedKeyLookup<TValue>>
  activeBatches: number
  queue: Set<PendingBatch<TValue>>
}

export function createCoalescedBatchState<TValue>(): CoalescedBatchState<TValue> {
  return { cache: new Map(), inFlight: new Map(), activeBatches: 0, queue: new Set() }
}

export function lruGet<K, V>(cache: Map<K, V>, key: K): V | undefined {
  if (!cache.has(key)) {
    return undefined
  }
  const value = cache.get(key)!
  cache.delete(key)
  cache.set(key, value)
  return value
}

export function lruSet<K, V>(cache: Map<K, V>, key: K, value: V, max: number): void {
  if (cache.has(key)) {
    cache.delete(key)
  } else if (cache.size >= max) {
    const oldest = cache.keys().next()
    if (!oldest.done) {
      cache.delete(oldest.value)
    }
  }
  cache.set(key, value)
}

function pumpBatchQueue<TValue>(state: CoalescedBatchState<TValue>): void {
  while (state.activeBatches < MAX_CONCURRENT_BATCHES && state.queue.size > 0) {
    const first = state.queue.values().next()
    if (first.done) {
      break
    }
    const next = first.value
    state.queue.delete(next)
    const liveKeys = next.keys.filter((key) => {
      const entry = next.entries.get(key)
      if (!entry || entry.cancelled || entry.waiters <= 0) {
        return false
      }
      if (state.cache.has(key)) {
        entry.cancelled = true
        if (state.inFlight.get(key) === entry) {
          state.inFlight.delete(key)
        }
        next.entries.delete(key)
        next.liveEntries = Math.max(0, next.liveEntries - 1)
        entry.resolve(lruGet(state.cache, key))
        return false
      }
      return true
    })
    if (liveKeys.length === 0) {
      for (const [key, entry] of next.entries) {
        if (state.inFlight.get(key) === entry) {
          state.inFlight.delete(key)
        }
        entry.resolve(undefined)
      }
      continue
    }
    next.keys = liveKeys
    for (const key of liveKeys) {
      const entry = next.entries.get(key)
      if (entry) {
        entry.dispatched = true
      }
    }
    state.activeBatches++
    next.run()
  }
}

function releaseSharedLookup<TValue>(
  state: CoalescedBatchState<TValue>,
  key: string,
  entry: SharedKeyLookup<TValue>
): void {
  entry.waiters = Math.max(0, entry.waiters - 1)
  if (entry.waiters === 0 && !entry.cancelled) {
    entry.cancelled = true
    if (state.inFlight.get(key) === entry) {
      state.inFlight.delete(key)
    }
    entry.batch.entries.delete(key)
    entry.batch.liveEntries = Math.max(0, entry.batch.liveEntries - 1)
    if (entry.batch.liveEntries === 0) {
      state.queue.delete(entry.batch)
      entry.batch.abort.abort()
    }
    entry.resolve(undefined)
  }
}

export function awaitWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T | null> {
  if (signal.aborted) {
    return Promise.resolve(null)
  }
  return new Promise<T | null>((resolve) => {
    let settled = false
    const finish = (value: T | null) => {
      if (settled) {
        return
      }
      settled = true
      signal.removeEventListener('abort', onAbort)
      resolve(value)
    }
    const onAbort = () => finish(null)
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(finish, () => finish(null))
  })
}

/** Shared 1-at-a-time coalescing, LRU-cached, immediately cancellable batch lookup. */
export async function readCoalescedBatches<TValue>(
  state: CoalescedBatchState<TValue>,
  keys: readonly string[],
  fetchBatch: (
    batchKeys: readonly string[],
    signal: AbortSignal
  ) => Promise<ReadonlyMap<string, TValue>>,
  options: {
    maxBatchSize: number
    maxCache: number
    timeoutMs: number
    signal?: AbortSignal
  }
): Promise<Map<string, TValue> | null> {
  if (keys.length === 0 || options.signal?.aborted) {
    return null
  }
  const localAbort = new AbortController()
  const watched: { key: string; entry: SharedKeyLookup<TValue> }[] = []
  let released = false
  const releaseWatched = () => {
    if (released) {
      return
    }
    released = true
    for (const item of watched) {
      releaseSharedLookup(state, item.key, item.entry)
    }
  }
  const onCallerAbort = () => {
    localAbort.abort()
    releaseWatched()
  }
  options.signal?.addEventListener('abort', onCallerAbort, { once: true })
  const timer = setTimeout(onCallerAbort, options.timeoutMs)
  try {
    const result = new Map<string, TValue>()
    const pending: { key: string; entry: SharedKeyLookup<TValue> }[] = []
    const uncached: string[] = []
    const seen = new Set<string>()
    for (const key of keys) {
      if (seen.has(key)) {
        continue
      }
      seen.add(key)
      const cached = lruGet(state.cache, key)
      if (cached !== undefined) {
        result.set(key, cached)
        continue
      }
      const existing = state.inFlight.get(key)
      if (existing && !existing.cancelled) {
        existing.waiters++
        watched.push({ key, entry: existing })
        pending.push({ key, entry: existing })
      } else {
        uncached.push(key)
      }
    }
    for (
      let offset = 0;
      offset < uncached.length && !localAbort.signal.aborted;
      offset += options.maxBatchSize
    ) {
      const chunk = uncached.slice(offset, offset + options.maxBatchSize)
      const batchEntries = new Map<string, SharedKeyLookup<TValue>>()
      const batchAbort = new AbortController()
      const batch: PendingBatch<TValue> = {
        keys: chunk,
        entries: batchEntries,
        liveEntries: chunk.length,
        abort: batchAbort,
        run: () => {
          void (async () => {
            try {
              const fetched = await fetchBatch(batch.keys, batchAbort.signal)
              for (const key of batch.keys) {
                if (fetched.has(key)) {
                  const value = fetched.get(key)!
                  lruSet(state.cache, key, value, options.maxCache)
                  batchEntries.get(key)?.resolve(value)
                } else {
                  batchEntries.get(key)?.resolve(undefined)
                }
              }
            } catch {
              for (const key of batch.keys) {
                batchEntries.get(key)?.resolve(undefined)
              }
            } finally {
              for (const [key, entry] of batchEntries) {
                if (state.inFlight.get(key) === entry) {
                  state.inFlight.delete(key)
                }
                entry.resolve(undefined)
              }
              state.activeBatches = Math.max(0, state.activeBatches - 1)
              pumpBatchQueue(state)
            }
          })()
        }
      }
      for (const key of chunk) {
        let resolve!: (value: TValue | undefined) => void
        const promise = new Promise<TValue | undefined>((res) => {
          resolve = res
        })
        const entry: SharedKeyLookup<TValue> = {
          promise,
          resolve,
          waiters: 1,
          dispatched: false,
          cancelled: false,
          batch
        }
        state.inFlight.set(key, entry)
        batchEntries.set(key, entry)
        watched.push({ key, entry })
        pending.push({ key, entry })
      }
      state.queue.add(batch)
      pumpBatchQueue(state)
    }
    if (pending.length > 0) {
      const settled = await awaitWithAbort(
        Promise.all(pending.map(({ entry }) => entry.promise)),
        localAbort.signal
      )
      if (!settled || localAbort.signal.aborted) {
        return null
      }
      pending.forEach(({ key }, index) => {
        const value = settled[index]
        if (value !== undefined) {
          result.set(key, value)
        }
      })
    }
    return localAbort.signal.aborted ? null : result
  } catch {
    return null
  } finally {
    clearTimeout(timer)
    options.signal?.removeEventListener('abort', onCallerAbort)
    releaseWatched()
  }
}
