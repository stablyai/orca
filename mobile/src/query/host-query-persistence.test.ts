import { hashKey, QueryClient } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as z from 'zod'
import {
  decodeDeviceStoreValue,
  encodeDeviceStoreValue
} from '../device-store/device-store-value-codec'
import { orcaQueryStoreKey, type OrcaQueryStoreBackend } from '../device-store/query-storage'
import { hostQueryKey, type HostQueryKey } from './host-query-key'
import {
  createHostQueryPersistence,
  holdsRestoredHostQueryData,
  persistedHostQueryKey,
  type HostQueryPersist,
  type PersistedHostFamily
} from './host-query-persistence'

type SampleData = { label: string }

const SAMPLE_PERSIST: HostQueryPersist<SampleData> = {
  version: 1,
  dataSchema: z.object({ label: z.string() })
}

const STREAM_FAMILY: PersistedHostFamily<SampleData> = {
  family: 'tasks.stream',
  persist: SAMPLE_PERSIST
}

function makeQueryKey(family: string, id: string): HostQueryKey {
  return hostQueryKey('host-1', family, { exec: 'local' }, { id })
}

function createMemoryBackend(hostId: string, options?: { delayRead?: () => Promise<void> }) {
  const rows = new Map<string, string>()
  const backend: OrcaQueryStoreBackend = {
    hostId,
    read: async (keys) => {
      if (options?.delayRead) {
        await options.delayRead()
      }
      return { status: 'ok', values: keys.map((key) => rows.get(key) ?? null) }
    },
    write: async (ops) => {
      for (const op of ops) {
        if (op.value === null) {
          rows.delete(op.key)
        } else {
          rows.set(op.key, op.value)
        }
      }
      return { written: true }
    }
  }
  return { backend, rows }
}

function seedStoredRecord(
  rows: Map<string, string>,
  family: string,
  queryKey: HostQueryKey,
  data: SampleData,
  updatedAt: number
): string {
  const queryHash = hashKey(queryKey)
  rows.set(
    orcaQueryStoreKey(`q1|${family}@1-${queryHash}`),
    encodeDeviceStoreValue({
      queryKey,
      queryHash,
      buster: '',
      state: {
        data,
        dataUpdatedAt: updatedAt,
        dataUpdateCount: 1,
        error: null,
        errorUpdatedAt: 0,
        errorUpdateCount: 0,
        fetchFailureCount: 0,
        fetchFailureReason: null,
        fetchMeta: null,
        isInvalidated: false,
        status: 'success',
        fetchStatus: 'idle'
      }
    })
  )
  return queryHash
}

function createTrackedPersistence(queryClient: QueryClient, backend: OrcaQueryStoreBackend) {
  const OriginalMap = globalThis.Map
  const OriginalSet = globalThis.Set
  const maps: Map<unknown, unknown>[] = []
  const sets: Set<unknown>[] = []
  class TrackedMap<K, V> extends OriginalMap<K, V> {
    constructor(entries?: readonly (readonly [K, V])[] | null) {
      super(entries)
      maps.push(this)
    }
  }
  class TrackedSet<T> extends OriginalSet<T> {
    constructor(values?: readonly T[] | null) {
      super(values)
      sets.push(this)
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test-only instrumentation around constructor calls to count retained collection entries without production seams.
  globalThis.Map = TrackedMap as typeof Map
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test-only instrumentation around constructor calls to count retained collection entries without production seams.
  globalThis.Set = TrackedSet as typeof Set
  try {
    const persistence = createHostQueryPersistence(queryClient, backend)
    return {
      persistence,
      totalMapEntries: () => maps.reduce((sum, map) => sum + map.size, 0),
      totalSetEntries: () => sets.reduce((sum, set) => sum + set.size, 0)
    }
  } finally {
    globalThis.Map = OriginalMap
    globalThis.Set = OriginalSet
  }
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve()
  }
}

describe('host-query-persistence lifecycle & race safety (STA-32919 / STA-32755)', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('retains zero per-query entries after removal/GC and bounds unobserved restore misses', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-23T00:00:00Z'))
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 5_000 } }
    })
    const { backend, rows } = createMemoryBackend('host-1')
    const tracked = createTrackedPersistence(queryClient, backend)
    try {
      const streamKeys = Array.from({ length: 60 }, (_, index) =>
        makeQueryKey('tasks.stream', `search-${index}`)
      )
      const listKeys = Array.from({ length: 40 }, (_, index) =>
        makeQueryKey('tasks.list', `list-${index}`)
      )

      // Persist 100 distinct queries across two families.
      for (const [index, queryKey] of [...streamKeys, ...listKeys].entries()) {
        queryClient.getQueryCache().build(queryClient, {
          queryKey,
          meta: { persist: SAMPLE_PERSIST },
          gcTime: 5_000
        })
        queryClient.setQueryData<SampleData>(
          queryKey,
          { label: `item-${index}` },
          { updatedAt: Date.now() + 1 }
        )
      }
      await flushMicrotasks()
      await tracked.persistence.flush()
      expect(rows.size).toBe(100)

      // Evict half of them (and also evict a key not present in QueryCache).
      for (const queryKey of streamKeys.slice(0, 30)) {
        tracked.persistence.evict(queryKey, SAMPLE_PERSIST)
      }
      for (const queryKey of listKeys.slice(0, 20)) {
        tracked.persistence.evict(queryKey, SAMPLE_PERSIST)
      }
      tracked.persistence.evict(makeQueryKey('tasks.stream', 'never-cached'), SAMPLE_PERSIST)

      // Restore a persisted key without observing it (so query.meta?.persist is undefined), then let GC drop it.
      const restoredOnlyKey = streamKeys[59]!
      const restoredOnlyHash = hashKey(restoredOnlyKey)
      queryClient.removeQueries({ queryKey: restoredOnlyKey, exact: true })
      const restoreEntry = persistedHostQueryKey(STREAM_FAMILY, restoredOnlyKey)
      expect(restoreEntry).not.toBeNull()
      const restorePromise = tracked.persistence.restore([restoreEntry!])
      await vi.advanceTimersByTimeAsync(10)
      await restorePromise
      expect(holdsRestoredHostQueryData(queryClient, restoredOnlyHash)).toBe(true)

      // Remove half explicitly and let TanStack GC expire the rest.
      for (const queryKey of streamKeys.slice(0, 50)) {
        queryClient.removeQueries({ queryKey, exact: true })
      }
      // Advance past gcTime (5s) and SAME_DATA_REWRITE_MS (60s), then flush storage.
      await vi.advanceTimersByTimeAsync(65_000)
      await flushMicrotasks()
      await tracked.persistence.flush()

      expect(queryClient.getQueryCache().getAll()).toHaveLength(0)
      expect(holdsRestoredHostQueryData(queryClient, restoredOnlyHash)).toBe(false)
      expect(tracked.totalSetEntries()).toBe(0)
      // Only constant O(1) entries remain: 1 host registration in `byHost` + 2 family persisters.
      expect(tracked.totalMapEntries()).toBeLessThanOrEqual(3)

      // Unobserved restore() misses (e.g. dynamic task-list searches) must stay strictly bounded and clear on stop().
      const missedKeys = Array.from({ length: 150 }, (_, index) =>
        persistedHostQueryKey(STREAM_FAMILY, makeQueryKey('tasks.stream', `miss-${index}`))!
      )
      await tracked.persistence.restore(missedKeys)
      expect(tracked.totalSetEntries()).toBeLessThanOrEqual(64)
      tracked.persistence.stop()
      expect(tracked.totalSetEntries()).toBe(0)
    } finally {
      tracked.persistence.stop()
      queryClient.clear()
    }
  })

  it('blocks in-flight persistQuery after evict() and survives throwing strip() without dropping the next write', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-23T00:00:00Z'))
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const { backend, rows } = createMemoryBackend('host-1')
    const tracked = createTrackedPersistence(queryClient, backend)
    try {
      const queryKey = makeQueryKey('tasks.stream', 'race-persist')
      queryClient.getQueryCache().build(queryClient, {
        queryKey,
        meta: { persist: SAMPLE_PERSIST }
      })

      // 1. Write starts an async persistQuery microtask; synchronous evict() must drop it.
      queryClient.setQueryData<SampleData>(queryKey, { label: 'stale' }, { updatedAt: 1_000 })
      tracked.persistence.evict(queryKey, SAMPLE_PERSIST)
      await flushMicrotasks()
      await tracked.persistence.flush()
      expect(rows.size).toBe(0)

      // 2. Concurrent writes -> synchronous evict() -> same-millisecond re-write: prior writes dropped, latest kept.
      queryClient.setQueryData<SampleData>(queryKey, { label: 'evicted-v1' }, { updatedAt: 2_000 })
      queryClient.setQueryData<SampleData>(queryKey, { label: 'evicted-v2' }, { updatedAt: 2_001 })
      tracked.persistence.evict(queryKey, SAMPLE_PERSIST)
      queryClient.setQueryData<SampleData>(queryKey, { label: 'fresh-v3' }, { updatedAt: 2_001 })
      await flushMicrotasks()
      await tracked.persistence.flush()
      expect(rows.size).toBe(1)
      expect(decodeDeviceStoreValue([...rows.values()][0] ?? '')).toMatchObject({
        state: { data: { label: 'fresh-v3' } }
      })

      // 3. Throwing persist.strip on Write #1 must NOT steal/poison the token for synchronous Write #2.
      let shouldThrow = true
      const throwingPersist: HostQueryPersist<SampleData> = {
        version: 2,
        dataSchema: z.object({ label: z.string() }),
        strip: (data) => {
          if (shouldThrow) {
            shouldThrow = false
            throw new Error('strip boom')
          }
          return data
        }
      }
      const throwingKey = makeQueryKey('tasks.stream', 'strip-throw')
      queryClient.getQueryCache().build(queryClient, {
        queryKey: throwingKey,
        meta: { persist: throwingPersist }
      })
      queryClient.setQueryData<SampleData>(throwingKey, { label: 'bad-1' }, { updatedAt: 3_000 })
      queryClient.setQueryData<SampleData>(throwingKey, { label: 'good-2' }, { updatedAt: 3_001 })
      await flushMicrotasks()
      await tracked.persistence.flush()
      const throwingHash = hashKey(throwingKey)
      const storedThrowing = rows.get(orcaQueryStoreKey(`q1|tasks.stream@2-${throwingHash}`))
      expect(storedThrowing).toBeDefined()
      expect(decodeDeviceStoreValue(storedThrowing!)).toMatchObject({
        state: { data: { label: 'good-2' } }
      })

      // Removing queries and pruning storage leaves zero per-query tracking entries.
      queryClient.removeQueries({ queryKey, exact: true })
      queryClient.removeQueries({ queryKey: throwingKey, exact: true })
      await vi.advanceTimersByTimeAsync(65_000)
      await tracked.persistence.flush()
      expect(tracked.totalSetEntries()).toBe(0)
      // 1 byHost + 2 family persister versions
      expect(tracked.totalMapEntries()).toBeLessThanOrEqual(3)
    } finally {
      tracked.persistence.stop()
      queryClient.clear()
    }
  })

  it('blocks in-flight restoreOne on evict() or stop(), and settles even if a QueryCache listener throws', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-23T00:00:00Z'))
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    let releaseRead!: () => void
    let readBlocked = new Promise<void>((resolve) => {
      releaseRead = resolve
    })
    const { backend, rows } = createMemoryBackend('host-1', { delayRead: () => readBlocked })
    const evictKey = makeQueryKey('tasks.stream', 'race-restore-evict')
    const evictHash = seedStoredRecord(
      rows,
      'tasks.stream',
      evictKey,
      { label: 'from-disk' },
      Date.now() - 1_000
    )

    const tracked = createTrackedPersistence(queryClient, backend)
    try {
      // 1. evict() before afterRestoreMacroTask fires blocks resurrection and releases in-flight guard.
      const restorePromise = tracked.persistence.restore([
        persistedHostQueryKey(STREAM_FAMILY, evictKey)!
      ])
      releaseRead()
      await flushMicrotasks()
      tracked.persistence.evict(evictKey, SAMPLE_PERSIST)
      await vi.advanceTimersByTimeAsync(10)
      await restorePromise

      expect(queryClient.getQueryData(evictKey)).toBeUndefined()
      expect(holdsRestoredHostQueryData(queryClient, evictHash)).toBe(false)
      await tracked.persistence.flush()
      expect(rows.size).toBe(0)
      expect(tracked.totalMapEntries()).toBeLessThanOrEqual(2)

      // 2. A throwing QueryCache subscriber during restoreOne still settles and releases guards.
      const throwKey = makeQueryKey('tasks.stream', 'restore-listener-throw')
      seedStoredRecord(rows, 'tasks.stream', throwKey, { label: 'disk-throw' }, Date.now() - 500)
      readBlocked = Promise.resolve()
      const unsubThrow = queryClient.getQueryCache().subscribe((event) => {
        if (event.type === 'updated' && event.query.queryHash === hashKey(throwKey)) {
          throw new Error('listener boom')
        }
      })
      try {
        const throwRestore = tracked.persistence.restore([
          persistedHostQueryKey(STREAM_FAMILY, throwKey)!
        ])
        let caughtTimerError: unknown = null
        try {
          await vi.advanceTimersByTimeAsync(10)
        } catch (err) {
          caughtTimerError = err
        }
        expect(caughtTimerError).toBeInstanceOf(Error)
        await throwRestore
      } finally {
        unsubThrow()
      }
      queryClient.removeQueries({ queryKey: throwKey, exact: true })
      expect(tracked.totalMapEntries()).toBeLessThanOrEqual(2)

      // 3. stop() before afterRestoreMacroTask fires prevents writing back into queryClient or restoredKeys.
      const stopKey = makeQueryKey('tasks.stream', 'race-restore-stop')
      const stopHash = seedStoredRecord(
        rows,
        'tasks.stream',
        stopKey,
        { label: 'from-disk-stop' },
        Date.now() - 1_000
      )
      readBlocked = new Promise<void>((resolve) => {
        releaseRead = resolve
      })
      const stopRestore = tracked.persistence.restore([
        persistedHostQueryKey(STREAM_FAMILY, stopKey)!
      ])
      releaseRead()
      await flushMicrotasks()
      tracked.persistence.stop()
      await vi.advanceTimersByTimeAsync(10)
      await stopRestore

      expect(queryClient.getQueryData(stopKey)).toBeUndefined()
      expect(holdsRestoredHostQueryData(queryClient, stopHash)).toBe(false)
      expect(tracked.totalSetEntries()).toBe(0)
      // After stop(), byHost dropped this host, leaving only the 1 family persister entry.
      expect(tracked.totalMapEntries()).toBeLessThanOrEqual(1)
    } finally {
      tracked.persistence.stop()
      queryClient.clear()
    }
  })
})
