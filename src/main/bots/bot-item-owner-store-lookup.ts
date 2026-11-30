// Store-scoped bounded, coalesced, abort/timeout-aware owning-bot lookup from the bots DB worker.
import type { Bot } from '../../shared/bot-types'
import { normalizeBotItemOwner, type BotItemOwner } from '../../shared/bots/bot-item-owner'
import type { BotItemsRemote } from './bot-items-ops'

const ITEM_OWNER_READ_TIMEOUT_MS = 250
const MAX_LEGACY_ITEM_UIDS = 200
const MAX_CACHED_ITEM_OWNERS = 20_000
const MAX_CONCURRENT_OWNER_BATCHES = 1

type SharedUidLookup = {
  /** `undefined` signals a transient lookup error or cancellation; `null` is confirmed absence. */
  promise: Promise<string | null | undefined>
  resolve: (value: string | null | undefined) => void
  waiters: number
  dispatched: boolean
  cancelled: boolean
  batch: PendingOwnerBatch
}

type PendingOwnerBatch = {
  uids: string[]
  entries: Map<string, SharedUidLookup>
  liveEntries: number
  run: () => void
}

type StoreLookupState = {
  cache: Map<string, string | null>
  inFlight: Map<string, SharedUidLookup>
  activeBatches: number
  queue: Set<PendingOwnerBatch>
}

type OwnerLookupStore = Pick<BotItemsRemote, 'ownerBotIds'>

const storeLookupStateByStore = new WeakMap<OwnerLookupStore, StoreLookupState>()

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

function storeLookupStateFor(store: OwnerLookupStore): StoreLookupState {
  let state = storeLookupStateByStore.get(store)
  if (!state) {
    state = { cache: new Map(), inFlight: new Map(), activeBatches: 0, queue: new Set() }
    storeLookupStateByStore.set(store, state)
  }
  return state
}

function pumpStoreQueue(state: StoreLookupState): void {
  while (state.activeBatches < MAX_CONCURRENT_OWNER_BATCHES && state.queue.size > 0) {
    const first = state.queue.values().next()
    if (first.done) {
      break
    }
    const next = first.value
    state.queue.delete(next)
    const liveUids = next.uids.filter((uid) => {
      const entry = next.entries.get(uid)
      return entry !== undefined && !entry.cancelled && entry.waiters > 0
    })
    if (liveUids.length === 0) {
      for (const [uid, entry] of next.entries) {
        if (state.inFlight.get(uid) === entry) {
          state.inFlight.delete(uid)
        }
        entry.resolve(undefined)
      }
      continue
    }
    next.uids = liveUids
    for (const uid of liveUids) {
      const entry = next.entries.get(uid)
      if (entry) {
        entry.dispatched = true
      }
    }
    state.activeBatches++
    next.run()
  }
}

function releaseSharedLookup(state: StoreLookupState, uid: string, entry: SharedUidLookup): void {
  entry.waiters = Math.max(0, entry.waiters - 1)
  if (entry.waiters === 0 && !entry.dispatched && !entry.cancelled) {
    entry.cancelled = true
    if (state.inFlight.get(uid) === entry) {
      state.inFlight.delete(uid)
    }
    entry.batch.entries.delete(uid)
    entry.batch.liveEntries = Math.max(0, entry.batch.liveEntries - 1)
    if (entry.batch.liveEntries === 0) {
      state.queue.delete(entry.batch)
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

/** Normalize only the distinct bot IDs resolved from item rows; skips catalog work when none resolved. */
export function resolveCatalogOwners(
  bots: () => readonly Pick<Bot, 'id' | 'name'>[],
  botIds: Iterable<string | null | undefined>
): Map<string, BotItemOwner> {
  const needed = new Set<string>()
  for (const botId of botIds) {
    if (botId) {
      needed.add(botId)
    }
  }
  const index = new Map<string, BotItemOwner>()
  if (needed.size === 0) {
    return index
  }
  for (const bot of bots()) {
    if (!needed.has(bot.id)) {
      continue
    }
    const owner = normalizeBotItemOwner(bot.id, bot.name)
    if (owner) {
      index.set(owner.botId, owner)
    }
    if (index.size === needed.size) {
      break
    }
  }
  return index
}

/** Single owning bot ID when every referenced item resolves to the exact same owner_bot_id, else null. */
export function singleOwnerBotIdForUids(
  uids: readonly string[],
  ownerByUid: ReadonlyMap<string, string | null>
): string | null {
  let botId: string | null = null
  for (const uid of uids) {
    const found = ownerByUid.get(uid)
    if (!found || (botId !== null && botId !== found)) {
      return null
    }
    botId = found
  }
  return botId
}

/** Single owning bot only when every referenced item resolves to the exact same bot in the catalog. */
export function singleOwnerForUids(
  uids: readonly string[],
  ownerByUid: ReadonlyMap<string, string | null>,
  catalog: ReadonlyMap<string, BotItemOwner>
): BotItemOwner | null {
  const botId = singleOwnerBotIdForUids(uids, ownerByUid)
  return botId ? (catalog.get(botId) ?? null) : null
}

/** Bounded timeout + abort-aware store open and coalesced owner lookup; never admits work after expiry/abort. */
export async function readOwnerByUid(
  existingStore: () => Promise<Pick<BotItemsRemote, 'ownerBotIds'> | null>,
  uids: readonly string[],
  callerSignal?: AbortSignal
): Promise<Map<string, string | null> | null> {
  if (uids.length === 0 || callerSignal?.aborted) {
    return null
  }
  const localAbort = new AbortController()
  const onCallerAbort = () => localAbort.abort()
  callerSignal?.addEventListener('abort', onCallerAbort, { once: true })
  const timer = setTimeout(() => localAbort.abort(), ITEM_OWNER_READ_TIMEOUT_MS)
  const watched: { state: StoreLookupState; uid: string; entry: SharedUidLookup }[] = []
  try {
    const store = await awaitWithAbort(existingStore(), localAbort.signal)
    if (!store || localAbort.signal.aborted) {
      return null
    }
    const state = storeLookupStateFor(store)
    const result = new Map<string, string | null>()
    const pending: { uid: string; entry: SharedUidLookup }[] = []
    const uncached: string[] = []
    for (const uid of uids) {
      const cached = lruGet(state.cache, uid)
      if (cached !== undefined) {
        result.set(uid, cached)
        continue
      }
      const existing = state.inFlight.get(uid)
      if (existing && !existing.cancelled) {
        existing.waiters++
        watched.push({ state, uid, entry: existing })
        pending.push({ uid, entry: existing })
      } else {
        uncached.push(uid)
      }
    }
    for (
      let offset = 0;
      offset < uncached.length && !localAbort.signal.aborted;
      offset += MAX_LEGACY_ITEM_UIDS
    ) {
      const chunk = uncached.slice(offset, offset + MAX_LEGACY_ITEM_UIDS)
      const batchEntries = new Map<string, SharedUidLookup>()
      const batch: PendingOwnerBatch = {
        uids: chunk,
        entries: batchEntries,
        liveEntries: chunk.length,
        run: () => {
          void (async () => {
            try {
              const fetched = await store.ownerBotIds(batch.uids)
              for (const uid of batch.uids) {
                const ownerBotId = fetched[uid] ?? null
                lruSet(state.cache, uid, ownerBotId, MAX_CACHED_ITEM_OWNERS)
                batchEntries.get(uid)?.resolve(ownerBotId)
              }
            } catch {
              for (const uid of batch.uids) {
                batchEntries.get(uid)?.resolve(undefined)
              }
            } finally {
              for (const [uid, entry] of batchEntries) {
                if (state.inFlight.get(uid) === entry) {
                  state.inFlight.delete(uid)
                }
                entry.resolve(undefined)
              }
              state.activeBatches = Math.max(0, state.activeBatches - 1)
              pumpStoreQueue(state)
            }
          })()
        }
      }
      for (const uid of chunk) {
        let resolve!: (value: string | null | undefined) => void
        const promise = new Promise<string | null | undefined>((res) => {
          resolve = res
        })
        const entry: SharedUidLookup = {
          promise,
          resolve,
          waiters: 1,
          dispatched: false,
          cancelled: false,
          batch
        }
        state.inFlight.set(uid, entry)
        batchEntries.set(uid, entry)
        watched.push({ state, uid, entry })
        pending.push({ uid, entry })
      }
      state.queue.add(batch)
      pumpStoreQueue(state)
    }
    if (pending.length > 0) {
      const settled = await awaitWithAbort(
        Promise.all(pending.map(({ entry }) => entry.promise)),
        localAbort.signal
      )
      if (!settled || localAbort.signal.aborted) {
        return null
      }
      pending.forEach(({ uid }, index) => {
        const value = settled[index]
        if (value !== undefined) {
          result.set(uid, value)
        }
      })
    }
    return localAbort.signal.aborted ? null : result
  } catch {
    return null
  } finally {
    clearTimeout(timer)
    callerSignal?.removeEventListener('abort', onCallerAbort)
    for (const item of watched) {
      releaseSharedLookup(item.state, item.uid, item.entry)
    }
  }
}
