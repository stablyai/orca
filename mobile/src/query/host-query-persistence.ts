import {
  experimental_createQueryPersister,
  type PersistedQuery
} from '@tanstack/query-persist-client-core'
import { hashKey, type Query, type QueryClient } from '@tanstack/react-query'
import { keptBotsRevoked } from '../bots/hosts/kept-server-bot-listings'
import type * as z from 'zod'
import {
  createOrcaQueryStorage,
  orcaQueryStoreKey,
  type OrcaQueryStoreBackend
} from '../device-store/query-storage'
import type { HostQueryKey } from './host-query-key'
import { createPrimedQueryBackend } from './primed-query-backend'
import {
  createBoundedKeySet,
  createGatedQueryStorage,
  createInFlightEvictionGuards,
  createStoredDataCache
} from './query-persistence-tracking'

/** How a family's data is kept on the phone between launches. A family without it stays in memory. */
export type HostQueryPersist<TData> = {
  // Bump when the stored shape changes: records of another version are never read.
  version: number
  // Checks restored data; a record that fails it is removed, never shown.
  dataSchema: z.ZodType<TData, unknown>
  // Drops what must never paint from disk, such as live agent attention, before the write.
  strip?: (data: TData) => TData
}

/** A family as persistence sees it: its name and storage rules. */
export type PersistedHostFamily<TData> = {
  family: string
  persist?: HostQueryPersist<TData>
}

/** A key to restore, with the family whose rules apply to it. */
export type PersistedHostQueryKey = {
  queryKey: HostQueryKey
  persist: HostQueryPersist<unknown>
}

export function persistedHostQueryKey<TData>(
  family: PersistedHostFamily<TData>,
  queryKey: HostQueryKey
): PersistedHostQueryKey | null {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the record under this key was written from the same family's data, and its dataSchema checks it on restore.
  return family.persist ? { queryKey, persist: family.persist as HostQueryPersist<unknown> } : null
}

function hostQueryPersistOf(query: Query): HostQueryPersist<unknown> | undefined {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: hostQueryOptions and session.tabs write `persist` from the family's HostQueryPersist.
  return query.meta?.persist as HostQueryPersist<unknown> | undefined
}

// Per world, the keys whose data came from the store and no read has replaced yet.
const restoredKeys = new WeakMap<QueryClient, Set<string>>()
// Per world, a store per host: one in a page document, one per paired host in native Home. Absent keeps memory only.
const persistences = new WeakMap<QueryClient, Map<string, HostQueryPersistence>>()

function restoredKeysOf(queryClient: QueryClient): Set<string> {
  let keys = restoredKeys.get(queryClient)
  if (!keys) {
    keys = new Set()
    restoredKeys.set(queryClient, keys)
  }
  return keys
}

/**
 * Whether a key still holds what an earlier launch stored: shown, but possibly days old and unconfirmed by
 * any read in this document. Fetches are told so (`previousFromStore`).
 */
export function holdsRestoredHostQueryData(queryClient: QueryClient, queryHash: string): boolean {
  return restoredKeys.get(queryClient)?.has(queryHash) === true
}

// TanStack's storage key is `<prefix>-<queryHash>`; the version keeps old shapes from ever being read.
function familyPrefix(family: string, persist: { readonly version: number }): string {
  return `q1|${family}@${persist.version}`
}

// Stored data of any age paints (silently while online); this only bounds what a forgotten host leaves.
const STORED_FOR_MS = 14 * 24 * 60 * 60 * 1000
const MISSED_AT_BOOT_MAX = 64

/**
 * Restores stored keys a screen reads without observing them (its inputs come from its own state).
 * Resolves once each is applied or missed; at once where nothing is stored.
 */
export function restoreStoredHostQueries(
  queryClient: QueryClient,
  keys: readonly PersistedHostQueryKey[]
): Promise<void> {
  const byHost = persistences.get(queryClient)
  const hostIds = new Set(keys.map((key) => key.queryKey[1]))
  return Promise.all(
    [...hostIds].map(
      (hostId) =>
        byHost?.get(hostId)?.restore(keys.filter((key) => key.queryKey[1] === hostId)) ??
        Promise.resolve()
    )
  ).then(() => undefined)
}

/** This world's store for one host, if it keeps one. */
export function hostQueryPersistenceOf(
  queryClient: QueryClient,
  hostId: string
): HostQueryPersistence | undefined {
  return persistences.get(queryClient)?.get(hostId)
}

export type HostQueryPersistence = {
  // Restores keys that hold no data yet, from one store read; resolves once each is applied or missed.
  restore(keys: readonly PersistedHostQueryKey[]): Promise<void>
  // Removes one persisted key from storage and restore tracking.
  evict(queryKey: readonly unknown[], persist: { readonly version: number }): void
  // Writes what is pending now; for hidden and page close.
  flush(): Promise<void>
  // Stops writing this host's queries, as when the host is removed; writes already pending still flush.
  stop(): void
}

export function createHostQueryPersistence(
  queryClient: QueryClient,
  store: OrcaQueryStoreBackend
): HostQueryPersistence {
  const byHost = persistences.get(queryClient) ?? new Map<string, HostQueryPersistence>()
  persistences.set(queryClient, byHost)
  const primer = createPrimedQueryBackend(store)
  const storage = createOrcaQueryStorage(primer.backend)
  const persisters = new Map<
    string,
    ReturnType<typeof experimental_createQueryPersister<PersistedQuery>>
  >()
  // The newest dataUpdatedAt each key was persisted or restored with: a restore never writes itself back.
  const settledAt = new Map<string, number>()
  const inFlight = createInFlightEvictionGuards<PersistedQuery>()
  const gatedStorage = createGatedQueryStorage(storage, inFlight, settledAt)
  // The last data written per key and what it was stored as, so unchanged data keeps one stored object.
  const lastStored = createStoredDataCache()
  // One store read per key at a time; a second caller waits on the first.
  const restoring = new Map<string, Promise<void>>()
  // Keys a restore found empty: neither the screen's first observer nor a later restore reads them again.
  const missedAtBoot = createBoundedKeySet(MISSED_AT_BOOT_MAX)
  const triedOnMiss = new WeakSet<Query>()
  const restored = restoredKeysOf(queryClient)
  // The key a restore is writing, so its own success leaves the mark.
  let applyingRestore: string | null = null
  let stopped = false

  function persisterFor(family: string, persist: HostQueryPersist<unknown>) {
    const prefix = familyPrefix(family, persist)
    let persister = persisters.get(prefix)
    if (!persister) {
      persister = experimental_createQueryPersister<PersistedQuery>({
        storage: gatedStorage,
        prefix,
        maxAge: STORED_FOR_MS,
        serialize: (record) =>
          inFlight.claimPersistRecord(record.queryHash, () => ({
            ...record,
            state: {
              ...record.state,
              data: lastStored.resolve(record.queryHash, record.state.data, persist.strip),
              error: null,
              fetchFailureReason: null
            }
          })),
        // A throw makes TanStack remove the record.
        deserialize: (record) => ({
          ...record,
          state: { ...record.state, data: persist.dataSchema.parse(record.state.data) }
        })
      })
      persisters.set(prefix, persister)
    }
    return persister
  }

  function familyOf(queryKey: readonly unknown[]): string | null {
    const [scope, hostId, family] = queryKey
    return scope === 'orca' && hostId === store.hostId && typeof family === 'string' ? family : null
  }

  // Applied only to a key still empty: a live answer that landed first always wins. `after` is the boot
  // batch read: the key is claimed now, so an observer arriving meanwhile joins instead of reading again.
  function restoreOne(
    queryKey: readonly unknown[],
    persist: HostQueryPersist<unknown>,
    after: Promise<void> = Promise.resolve()
  ) {
    const family = familyOf(queryKey)
    const queryHash = hashKey(queryKey)
    if (family === null) {
      return Promise.resolve()
    }
    const pending = restoring.get(queryHash)
    if (pending) {
      return pending
    }
    const guard = inFlight.beginRestore(queryHash)
    const restore = new Promise<void>((settle) => {
      void after
        .then(() =>
          persisterFor(family, persist).retrieveQuery(queryHash, (record) => {
            try {
              const pairedHostId = queryKey[1]
              if (
                !stopped &&
                guard.isCurrent() &&
                queryClient.getQueryData(queryKey) === undefined &&
                // A revoked computer's kept bots are already fenced. Do not put its saved
                // home list back, including a restore that was already in flight.
                !(
                  family === 'bots.home' &&
                  typeof pairedHostId === 'string' &&
                  keptBotsRevoked(pairedHostId)
                )
              ) {
                const { data, dataUpdatedAt } = record.state
                settledAt.set(queryHash, dataUpdatedAt)
                // Marked first: listeners told of this write must already see it as an earlier launch's.
                restored.add(queryHash)
                applyingRestore = queryHash
                try {
                  queryClient.setQueryData(queryKey, data, { updatedAt: dataUpdatedAt })
                } finally {
                  applyingRestore = null
                }
              }
            } finally {
              settle()
            }
          })
        )
        .then(
          (data) => {
            // A restored record settles in the scheduled callback above.
            if (data === undefined) {
              settle()
            }
          },
          () => settle()
        )
    }).finally(() => {
      restoring.delete(queryHash)
      guard.release()
    })
    restoring.set(queryHash, restore)
    return restore
  }

  function forgetQuery(queryHash: string): void {
    settledAt.delete(queryHash)
    lastStored.delete(queryHash)
    restored.delete(queryHash)
  }

  const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
    const { query } = event
    const family = familyOf(query.queryKey)
    if (family === null) {
      return
    }
    if (event.type === 'removed') {
      forgetQuery(query.queryHash)
      missedAtBoot.delete(query.queryHash)
      return
    }
    const persist = hostQueryPersistOf(query)
    if (!persist) {
      return
    }
    // An observed key with no data, such as one past its gcTime, reads its record once beside the fetch.
    if (event.type === 'observerAdded') {
      if (
        query.state.data === undefined &&
        !triedOnMiss.has(query) &&
        !missedAtBoot.delete(query.queryHash)
      ) {
        triedOnMiss.add(query)
        void restoreOne(query.queryKey, persist)
      }
      return
    }
    // Fetches and setQueryData both land as success; only data newer than what the key holds on disk is written.
    if (event.type !== 'updated' || event.action.type !== 'success') {
      return
    }
    // Any write but the restore's own is this launch's, whatever its clock says; a listener's write during it included.
    if (query.queryHash === applyingRestore) {
      applyingRestore = null
    } else {
      restored.delete(query.queryHash)
    }
    missedAtBoot.delete(query.queryHash)
    const at = query.state.dataUpdatedAt
    if (at <= (settledAt.get(query.queryHash) ?? 0)) {
      return
    }
    settledAt.set(query.queryHash, at)
    const finishPersist = inFlight.beginPersist(query.queryHash)
    void persisterFor(family, persist).persistQuery(query).then(finishPersist, finishPersist)
  })

  const persistence: HostQueryPersistence = {
    async restore(keys) {
      const empty = keys.flatMap((key) => {
        const family = familyOf(key.queryKey)
        return family !== null &&
          queryClient.getQueryData(key.queryKey) === undefined &&
          !missedAtBoot.has(hashKey(key.queryKey))
          ? [{ ...key, family }]
          : []
      })
      // A key already being read joins that read below instead of reading again.
      const primed = primer.prime(
        empty.flatMap(({ queryKey, persist, family }) =>
          restoring.has(hashKey(queryKey))
            ? []
            : [orcaQueryStoreKey(`${familyPrefix(family, persist)}-${hashKey(queryKey)}`)]
        )
      )
      const batchRead = primed.catch(() => undefined)
      await Promise.all(
        empty.map(async ({ queryKey, persist }) => {
          await restoreOne(queryKey, persist, batchRead)
          if (!stopped && queryClient.getQueryData(queryKey) === undefined) {
            missedAtBoot.add(hashKey(queryKey))
          }
        })
      )
    },
    evict(queryKey, persist) {
      const family = familyOf(queryKey)
      if (family !== null) {
        const queryHash = hashKey(queryKey)
        inFlight.evict(queryHash)
        forgetQuery(queryHash)
        if (queryClient.getQueryCache().get(queryHash)) {
          missedAtBoot.add(queryHash)
        }
        storage.removeItem(`${familyPrefix(family, persist)}-${queryHash}`)
      }
    },
    flush: () => storage.flush(),
    stop() {
      stopped = true
      unsubscribe()
      missedAtBoot.clear()
      if (byHost.get(store.hostId) === persistence) {
        byHost.delete(store.hostId)
      }
    }
  }
  byHost.get(store.hostId)?.stop()
  byHost.set(store.hostId, persistence)
  return persistence
}
