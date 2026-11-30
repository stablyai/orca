// Store-scoped owning-bot lookup from the bots DB worker and owner-catalog resolution helpers.
import type { Bot } from '../../shared/bot-types'
import { normalizeBotItemOwner, type BotItemOwner } from '../../shared/bots/bot-item-owner'
import type { BotItemsRemote } from './bot-items-ops'
import {
  awaitWithAbort,
  createCoalescedBatchState,
  lruGet,
  lruSet,
  readCoalescedBatches,
  type CoalescedBatchState
} from './bot-item-owner-batch-queue'

const ITEM_OWNER_READ_TIMEOUT_MS = 250
const MAX_LEGACY_ITEM_UIDS = 200
const MAX_CACHED_ITEM_OWNERS = 20_000
const MAX_REMEMBERED_MAIL_OWNERS = 2_000

type OwnerLookupStore = Pick<BotItemsRemote, 'ownerBotIds'>

const storeLookupStateByStore = new WeakMap<OwnerLookupStore, CoalescedBatchState<string | null>>()
const catalogOwnersByList = new WeakMap<
  readonly Pick<Bot, 'id' | 'name'>[],
  Map<string, BotItemOwner>
>()
const recentItemMailOwnerBotId = new Map<string, string>()

/** Record the owning bot ID when Orca inserts item mail so same-process admission skips payload parsing and worker I/O. */
export function rememberItemMailOwnerBotId(messageId: string, ownerBotId: string): void {
  if (messageId && ownerBotId) {
    lruSet(recentItemMailOwnerBotId, messageId, ownerBotId, MAX_REMEMBERED_MAIL_OWNERS)
  }
}

export function knownItemMailOwnerBotId(messageId: string): string | null {
  return lruGet(recentItemMailOwnerBotId, messageId) ?? null
}

function storeLookupStateFor(store: OwnerLookupStore): CoalescedBatchState<string | null> {
  let state = storeLookupStateByStore.get(store)
  if (!state) {
    state = createCoalescedBatchState<string | null>()
    storeLookupStateByStore.set(store, state)
  }
  return state
}

/** Normalize only the distinct bot IDs resolved from item rows, reusing a WeakMap index when the catalog array is unchanged. */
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
  const list = bots()
  let byId = catalogOwnersByList.get(list)
  if (!byId) {
    byId = new Map()
    for (const bot of list) {
      const owner = normalizeBotItemOwner(bot.id, bot.name)
      if (owner) {
        byId.set(owner.botId, owner)
      }
    }
    catalogOwnersByList.set(list, byId)
  }
  for (const botId of needed) {
    const owner = byId.get(botId)
    if (owner) {
      index.set(botId, owner)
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

/** Bounded single-deadline + abort-aware store open and coalesced owner lookup; never admits work after expiry/abort. */
export async function readOwnerByUid(
  existingStore: () => Promise<OwnerLookupStore | null>,
  uids: readonly string[],
  callerSignal?: AbortSignal,
  timeoutMs = ITEM_OWNER_READ_TIMEOUT_MS
): Promise<Map<string, string | null> | null> {
  if (uids.length === 0 || callerSignal?.aborted || timeoutMs <= 0) {
    return null
  }
  const deadline = Date.now() + timeoutMs
  const openAbort = new AbortController()
  const onCallerAbort = () => openAbort.abort()
  callerSignal?.addEventListener('abort', onCallerAbort, { once: true })
  const openTimer = setTimeout(() => openAbort.abort(), timeoutMs)
  let store: OwnerLookupStore | null = null
  try {
    store = await awaitWithAbort(existingStore(), openAbort.signal)
  } catch {
    return null
  } finally {
    clearTimeout(openTimer)
    callerSignal?.removeEventListener('abort', onCallerAbort)
  }
  const remainingMs = deadline - Date.now()
  if (!store || callerSignal?.aborted || openAbort.signal.aborted || remainingMs <= 0) {
    return null
  }
  return readCoalescedBatches(
    storeLookupStateFor(store),
    uids,
    async (batchUids) => {
      const fetched = await store.ownerBotIds(batchUids)
      const mapped = new Map<string, string | null>()
      for (const uid of batchUids) {
        mapped.set(uid, fetched[uid] ?? null)
      }
      return mapped
    },
    {
      maxBatchSize: MAX_LEGACY_ITEM_UIDS,
      maxCache: MAX_CACHED_ITEM_OWNERS,
      timeoutMs: remainingMs,
      signal: callerSignal
    }
  )
}
