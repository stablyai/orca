// Authoritative owning-bot projection for Orca-authored item mail (at admission and on legacy reads)
// and legacy passive item notes. Bounded, deduplicated, coalesced on cold misses, never mutates storage.
import type { Bot } from '../../shared/bot-types'
import type {
  AgentSessionHistoryResult,
  AgentSessionSubscribeEvent
} from '../../shared/agent-session/agent-session-wire'
import type { AgentJournalRenderItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import {
  orchestrationMailNotice,
  type AgentMessageSource
} from '../../shared/agent-session/journal/agent-session-message-source'
import type { AgentSessionQueuedMessage } from '../../shared/agent-session/requests/agent-session-queued-message-wire'
import { BOT_ITEM_MAIL_SENDER } from '../../shared/bots/bot-item-mail-sender'
import { BOT_ITEM_MAIL_ID_PREFIX } from '../../shared/bots/bot-item-note-runs'
import {
  botItemMailPayloadUids,
  isBotItemMailSource,
  normalizeBotItemOwner,
  type BotItemOwner
} from '../../shared/bots/bot-item-owner'
import { withTimeout } from '../../shared/concurrency/promise-timeout-fallback'
import type { QueuePublication } from '../native-chat/agent-session-wire/delivery/structured-agent-session-queued-publication'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { StructuredMailItemOwner } from '../runtime/orchestration/mailbox/structured-pointer/structured-mailbox-pointer-host-contract'
import type { BotItemsRemote } from './bot-items-ops'

const ITEM_OWNER_READ_TIMEOUT_MS = 2_000
const MAX_LEGACY_MAIL_IDS = 100
const MAX_LEGACY_ITEM_UIDS = 200
const MAX_CACHED_MAIL_UIDS = 2_000
const MAX_CACHED_ITEM_OWNERS = 2_000

export type BotItemOwnerProjectionDeps = {
  existingStore: () => Promise<Pick<BotItemsRemote, 'ownerBotIds'> | null>
  bots: () => readonly Pick<Bot, 'id' | 'name'>[]
  getOrchestrationDb: () => Pick<OrchestrationDb, 'getMessageById'> | null
}

/** Immutable mailId -> item UIDs LRU cache scoped per orchestration DB instance. */
const mailUidsCacheByDb = new WeakMap<object, Map<string, readonly string[]>>()
/** Rotating scan offset per DB so legacy queues larger than the cache/batch still advance past any prefix. */
const mailCursorByDb = new WeakMap<object, number>()
/** Immutable item UID -> ownerBotId (or null when absent) LRU cache scoped per items store instance. */
const ownerBotIdCacheByStore = new WeakMap<object, Map<string, string | null>>()
/** In-flight cold-miss promises per store + UID so concurrent readers share one worker request. */
const inFlightOwnerByStore = new WeakMap<object, Map<string, Promise<string | null>>>()

function lruGet<K, V>(cache: Map<K, V>, key: K): V | undefined {
  if (!cache.has(key)) {
    return undefined
  }
  const value = cache.get(key)!
  cache.delete(key)
  cache.set(key, value)
  return value
}

function lruSet<K, V>(cache: Map<K, V>, key: K, value: V, max: number): void {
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

function mailUidsCacheFor(db: object): Map<string, readonly string[]> {
  let cache = mailUidsCacheByDb.get(db)
  if (!cache) {
    cache = new Map()
    mailUidsCacheByDb.set(db, cache)
  }
  return cache
}

function ownerBotIdCacheFor(store: object): Map<string, string | null> {
  let cache = ownerBotIdCacheByStore.get(store)
  if (!cache) {
    cache = new Map()
    ownerBotIdCacheByStore.set(store, cache)
  }
  return cache
}

function inFlightOwnerFor(store: object): Map<string, Promise<string | null>> {
  let map = inFlightOwnerByStore.get(store)
  if (!map) {
    map = new Map()
    inFlightOwnerByStore.set(store, map)
  }
  return map
}

/** Normalize only the distinct bot IDs actually resolved from item rows; skips catalog work when none resolved. */
function resolveCatalogOwners(
  bots: () => readonly Pick<Bot, 'id' | 'name'>[],
  ownerByUid: ReadonlyMap<string, string | null>
): Map<string, BotItemOwner> {
  const needed = new Set<string>()
  for (const botId of ownerByUid.values()) {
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

/** Single owning bot only when every referenced item resolves to the exact same bot in the catalog. */
function singleOwnerForUids(
  uids: readonly string[],
  ownerByUid: ReadonlyMap<string, string | null>,
  catalog: ReadonlyMap<string, BotItemOwner>
): BotItemOwner | null {
  if (uids.length === 0 || catalog.size === 0) {
    return null
  }
  let botId: string | null = null
  for (const uid of uids) {
    const found = ownerByUid.get(uid)
    if (!found) {
      return null
    }
    if (botId === null) {
      botId = found
    } else if (botId !== found) {
      return null
    }
  }
  return botId ? (catalog.get(botId) ?? null) : null
}

/** Single bounded timeout covering store open and coalesced batch lookup; caches immutable uid -> ownerBotId. */
async function readOwnerByUid(
  existingStore: BotItemOwnerProjectionDeps['existingStore'],
  uids: readonly string[],
  signal?: AbortSignal
): Promise<Map<string, string | null> | null> {
  if (uids.length === 0 || signal?.aborted) {
    return null
  }
  try {
    return await withTimeout(
      (async () => {
        const store = await existingStore()
        if (!store || signal?.aborted) {
          return null
        }
        const cache = ownerBotIdCacheFor(store)
        const inFlight = inFlightOwnerFor(store)
        const result = new Map<string, string | null>()
        const joined: { uid: string; promise: Promise<string | null> }[] = []
        const uncached: string[] = []
        for (const uid of uids) {
          const cached = lruGet(cache, uid)
          if (cached !== undefined) {
            result.set(uid, cached)
            continue
          }
          const pending = inFlight.get(uid)
          if (pending) {
            joined.push({ uid, promise: pending })
          } else if (uncached.length < MAX_LEGACY_ITEM_UIDS) {
            uncached.push(uid)
          }
        }
        if (uncached.length > 0 && !signal?.aborted) {
          const resolvers = new Map<string, (value: string | null) => void>()
          for (const uid of uncached) {
            inFlight.set(
              uid,
              new Promise<string | null>((resolve) => {
                resolvers.set(uid, resolve)
              })
            )
          }
          try {
            const fetched = await store.ownerBotIds(uncached)
            for (const uid of uncached) {
              const ownerBotId = fetched[uid] ?? null
              lruSet(cache, uid, ownerBotId, MAX_CACHED_ITEM_OWNERS)
              result.set(uid, ownerBotId)
              resolvers.get(uid)?.(ownerBotId)
            }
          } catch {
            for (const uid of uncached) {
              resolvers.get(uid)?.(null)
            }
          } finally {
            for (const uid of uncached) {
              inFlight.delete(uid)
            }
          }
        }
        if (joined.length > 0 && !signal?.aborted) {
          const settled = await Promise.all(joined.map((entry) => entry.promise))
          joined.forEach((entry, index) => {
            result.set(entry.uid, settled[index] ?? null)
          })
        }
        return signal?.aborted ? null : result
      })(),
      ITEM_OWNER_READ_TIMEOUT_MS,
      null
    )
  } catch {
    return null
  }
}

/** Admission-time enrichment for Orca-authored item mail; display-only and never blocks delivery. */
export function botItemOwnerOfMail(
  deps: Pick<BotItemOwnerProjectionDeps, 'existingStore' | 'bots'>
): StructuredMailItemOwner {
  return async (message) => {
    if (
      message.from_handle !== BOT_ITEM_MAIL_SENDER ||
      !message.id.startsWith(BOT_ITEM_MAIL_ID_PREFIX)
    ) {
      return null
    }
    const uids = botItemMailPayloadUids(message.payload)
    if (uids.length === 0) {
      return null
    }
    const ownerByUid = await readOwnerByUid(deps.existingStore, uids)
    if (!ownerByUid) {
      return null
    }
    const catalog = resolveCatalogOwners(deps.bots, ownerByUid)
    return singleOwnerForUids(uids, ownerByUid, catalog)
  }
}

function legacyQueuedMailIds(from: AgentMessageSource | undefined): string[] | null {
  if (!isBotItemMailSource(from)) {
    return null
  }
  const notice = orchestrationMailNotice(from)
  if (!notice || notice.itemOwner !== undefined) {
    return null
  }
  const ids = notice.messages.map((entry) => entry.messageId)
  return ids.length > 0 && ids.every((id) => id.startsWith(BOT_ITEM_MAIL_ID_PREFIX)) ? ids : null
}

function isLegacyNoteMissingOwner(item: AgentJournalRenderItem): boolean {
  return (
    item.body.kind === 'bot-item-note' &&
    item.body.owner === undefined &&
    (item.body.by === 'owner' || item.body.by === 'other-agent' || item.body.by === 'other-chat') &&
    item.body.entries.length > 0
  )
}

function resolveMailUids(
  db: Pick<OrchestrationDb, 'getMessageById'> | null,
  mailIds: readonly string[],
  signal?: AbortSignal
): Map<string, readonly string[]> {
  const result = new Map<string, readonly string[]>()
  if (!db || mailIds.length === 0 || signal?.aborted) {
    return result
  }
  const cache = mailUidsCacheFor(db)
  const start = (mailCursorByDb.get(db) ?? 0) % mailIds.length
  let dbReads = 0
  let nextCursor = start
  for (let offset = 0; offset < mailIds.length; offset++) {
    if (signal?.aborted) {
      break
    }
    const index = (start + offset) % mailIds.length
    const id = mailIds[index]!
    if (result.has(id)) {
      continue
    }
    const cached = lruGet(cache, id)
    if (cached !== undefined) {
      result.set(id, cached)
      continue
    }
    if (dbReads >= MAX_LEGACY_MAIL_IDS) {
      continue
    }
    dbReads++
    nextCursor = (index + 1) % mailIds.length
    try {
      const row = db.getMessageById(id)
      const uids =
        row && row.from_handle === BOT_ITEM_MAIL_SENDER ? botItemMailPayloadUids(row.payload) : []
      lruSet(cache, id, uids, MAX_CACHED_MAIL_UIDS)
      result.set(id, uids)
    } catch {
      result.set(id, [])
    }
  }
  if (dbReads > 0) {
    mailCursorByDb.set(db, nextCursor)
  }
  return result
}

function collectQueuedMailUids(
  cards: readonly AgentSessionQueuedMessage[],
  db: Pick<OrchestrationDb, 'getMessageById'> | null,
  signal?: AbortSignal
): { mailUids: Map<string, readonly string[]>; cardIds: Map<string, string[]> } {
  const cardIds = new Map<string, string[]>()
  const uniqueMailIds = new Set<string>()
  for (const card of cards) {
    const ids = legacyQueuedMailIds(card.body.from)
    if (!ids) {
      continue
    }
    cardIds.set(card.messageId, ids)
    for (const id of ids) {
      uniqueMailIds.add(id)
    }
  }
  return { mailUids: resolveMailUids(db, [...uniqueMailIds], signal), cardIds }
}

function withQueuedItemOwners(
  cards: readonly AgentSessionQueuedMessage[],
  cardIds: ReadonlyMap<string, string[]>,
  mailUids: ReadonlyMap<string, readonly string[]>,
  ownerByUid: ReadonlyMap<string, string | null>,
  catalog: ReadonlyMap<string, BotItemOwner>
): AgentSessionQueuedMessage[] | null {
  if (catalog.size === 0) {
    return null
  }
  let changed = false
  const next = cards.map((card) => {
    const ids = cardIds.get(card.messageId)
    if (!ids) {
      return card
    }
    const uids: string[] = []
    for (const id of ids) {
      const found = mailUids.get(id)
      if (!found || found.length === 0) {
        return card
      }
      uids.push(...found)
    }
    const owner = singleOwnerForUids([...new Set(uids)], ownerByUid, catalog)
    const from = card.body.from
    if (!owner || !from || from.orchestration?.message !== 'mail-notice') {
      return card
    }
    changed = true
    return {
      ...card,
      body: {
        ...card.body,
        from: {
          ...from,
          orchestration: {
            ...from.orchestration,
            itemOwner: owner
          }
        }
      }
    }
  })
  return changed ? next : null
}

function withNoteOwners(
  items: readonly AgentJournalRenderItem[],
  ownerByUid: ReadonlyMap<string, string | null>,
  catalog: ReadonlyMap<string, BotItemOwner>
): AgentJournalRenderItem[] | null {
  if (catalog.size === 0) {
    return null
  }
  let changed = false
  const next = items.map((item) => {
    if (!isLegacyNoteMissingOwner(item) || item.body.kind !== 'bot-item-note') {
      return item
    }
    const uids = [...new Set(item.body.entries.map((entry) => entry.uid))]
    const owner = singleOwnerForUids(uids, ownerByUid, catalog)
    if (!owner) {
      return item
    }
    changed = true
    return {
      ...item,
      body: {
        ...item.body,
        owner
      }
    }
  })
  return changed ? next : null
}

/** Enrich legacy queued item mail and legacy passive item notes on a history page without mutating storage. */
export async function projectBotItemOwnerHistory(
  result: AgentSessionHistoryResult,
  deps: BotItemOwnerProjectionDeps
): Promise<AgentSessionHistoryResult> {
  const cards = result.page.queuedMessages ?? []
  const legacyCards = cards.some((card) => legacyQueuedMailIds(card.body.from) !== null)
  const legacyNotes = result.page.items.some(isLegacyNoteMissingOwner)
  if (!legacyCards && !legacyNotes) {
    return result
  }
  const { mailUids, cardIds } = legacyCards
    ? collectQueuedMailUids(cards, deps.getOrchestrationDb())
    : { mailUids: new Map<string, readonly string[]>(), cardIds: new Map<string, string[]>() }
  const uids = new Set<string>()
  for (const list of mailUids.values()) {
    for (const uid of list) {
      uids.add(uid)
    }
  }
  if (legacyNotes) {
    for (const item of result.page.items) {
      if (!isLegacyNoteMissingOwner(item) || item.body.kind !== 'bot-item-note') {
        continue
      }
      for (const entry of item.body.entries) {
        uids.add(entry.uid)
      }
    }
  }
  if (uids.size === 0) {
    return result
  }
  const ownerByUid = await readOwnerByUid(deps.existingStore, [...uids])
  if (!ownerByUid) {
    return result
  }
  const catalog = resolveCatalogOwners(deps.bots, ownerByUid)
  if (catalog.size === 0) {
    return result
  }
  const nextCards = legacyCards
    ? withQueuedItemOwners(cards, cardIds, mailUids, ownerByUid, catalog)
    : null
  const nextItems = legacyNotes ? withNoteOwners(result.page.items, ownerByUid, catalog) : null
  if (!nextCards && !nextItems) {
    return result
  }
  return {
    ...result,
    page: {
      ...result.page,
      ...(nextItems ? { items: nextItems } : {}),
      ...(nextCards ? { queuedMessages: nextCards } : {})
    }
  }
}

/** Enrich legacy queued item mail on a live queue publication without mutating cached rows. */
export async function projectBotItemOwnerQueuePublication(
  publication: QueuePublication,
  deps: BotItemOwnerProjectionDeps,
  signal?: AbortSignal
): Promise<QueuePublication> {
  if (
    signal?.aborted ||
    !publication.queuedMessages.some((card) => legacyQueuedMailIds(card.body.from) !== null)
  ) {
    return publication
  }
  const { mailUids, cardIds } = collectQueuedMailUids(
    publication.queuedMessages,
    deps.getOrchestrationDb(),
    signal
  )
  const uids = new Set<string>()
  for (const list of mailUids.values()) {
    for (const uid of list) {
      uids.add(uid)
    }
  }
  if (uids.size === 0 || signal?.aborted) {
    return publication
  }
  const ownerByUid = await readOwnerByUid(deps.existingStore, [...uids], signal)
  if (!ownerByUid || signal?.aborted) {
    return publication
  }
  const catalog = resolveCatalogOwners(deps.bots, ownerByUid)
  const nextCards = withQueuedItemOwners(
    publication.queuedMessages,
    cardIds,
    mailUids,
    ownerByUid,
    catalog
  )
  return nextCards ? { ...publication, queuedMessages: nextCards } : publication
}

/** Enrich legacy passive item notes on subscribe snapshots, resets, and batches without mutating cached rows. */
export async function projectBotItemOwnerSubscribeEvent(
  event: AgentSessionSubscribeEvent,
  deps: Pick<BotItemOwnerProjectionDeps, 'existingStore' | 'bots'>,
  signal?: AbortSignal
): Promise<AgentSessionSubscribeEvent> {
  if (signal?.aborted) {
    return event
  }
  const items =
    event.type === 'snapshot' || event.type === 'reset'
      ? event.page.items
      : event.type === 'batch'
        ? event.batch.items
        : null
  if (!items || !items.some(isLegacyNoteMissingOwner)) {
    return event
  }
  const uids = new Set<string>()
  for (const item of items) {
    if (!isLegacyNoteMissingOwner(item) || item.body.kind !== 'bot-item-note') {
      continue
    }
    for (const entry of item.body.entries) {
      uids.add(entry.uid)
    }
  }
  if (uids.size === 0 || signal?.aborted) {
    return event
  }
  const ownerByUid = await readOwnerByUid(deps.existingStore, [...uids], signal)
  if (!ownerByUid || signal?.aborted) {
    return event
  }
  const catalog = resolveCatalogOwners(deps.bots, ownerByUid)
  const nextItems = withNoteOwners(items, ownerByUid, catalog)
  if (!nextItems) {
    return event
  }
  return event.type === 'snapshot' || event.type === 'reset'
    ? { ...event, page: { ...event.page, items: nextItems } }
    : { ...event, batch: { ...event.batch, items: nextItems } }
}
