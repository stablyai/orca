// Authoritative owning-bot projection for Orca-authored item mail (at admission and on legacy reads)
// and legacy passive item notes. Bounded, deduplicated, WeakMap-memoized per live body, and
// abort/timeout-aware so abandoned or expired lookups never admit worker calls.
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
import type { QueuePublication } from '../native-chat/agent-session-wire/delivery/structured-agent-session-queued-publication'
import type { MessageRow } from '../runtime/orchestration/db/orchestration-records'
import type { StructuredMailItemOwner } from '../runtime/orchestration/mailbox/structured-pointer/structured-mailbox-pointer-host-contract'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { BotItemsRemote } from './bot-items-ops'

const ITEM_OWNER_READ_TIMEOUT_MS = 2_000
const MAX_LEGACY_MAIL_IDS = 100
const MAX_LEGACY_ITEM_UIDS = 200
const MAX_CACHED_MAIL_UIDS = 2_000
const MAX_CACHED_ITEM_OWNERS = 2_000
const MAX_CONCURRENT_OWNER_BATCHES = 4

export type BotItemOwnerMailReader = {
  /** Stable identity of the backing DB for cache/cursor scoping. */
  key: object
  getMessageById: (id: string) => Pick<MessageRow, 'from_handle' | 'payload'> | null
}

export type BotItemOwnerProjectionDeps = {
  existingStore: () => Promise<Pick<BotItemsRemote, 'ownerBotIds'> | null>
  bots: () => readonly Pick<Bot, 'id' | 'name'>[]
  getOrchestrationDb: () => BotItemOwnerMailReader | null
}

export function botItemOwnerDepsForRuntime(
  runtime: Pick<OrcaRuntimeService, 'botItems' | 'bots' | 'getOrchestrationDb'>
): BotItemOwnerProjectionDeps {
  return {
    existingStore: () => runtime.botItems.existingStore(),
    bots: () => runtime.bots.list(),
    getOrchestrationDb: () => {
      const db = runtime.getOrchestrationDb()
      return db ? { key: db, getMessageById: (id) => db.getMessageById(id) } : null
    }
  }
}

type SharedUidLookup = {
  promise: Promise<string | null>
  resolve: (value: string | null) => void
  waiters: number
  dispatched: boolean
  cancelled: boolean
}

type PendingOwnerBatch = {
  uids: string[]
  entries: Map<string, SharedUidLookup>
  run: () => void
}

type StoreLookupState = {
  cache: Map<string, string | null>
  inFlight: Map<string, SharedUidLookup>
  activeBatches: number
  queue: PendingOwnerBatch[]
}

/** Immutable mailId -> item UIDs LRU cache scoped per orchestration DB instance. */
const mailUidsCacheByDb = new WeakMap<object, Map<string, readonly string[]>>()
/** Rotating scan offset per DB so legacy queues larger than one batch advance past any prefix. */
const mailCursorByDb = new WeakMap<object, number>()
/** Store-scoped LRU cache, in-flight coalescing map, and bounded dispatch queue. */
const storeLookupStateByStore = new WeakMap<object, StoreLookupState>()
/** Per-live-card-body immutable single ownerBotId (or null when mixed/absent), GC'd with the card. */
const resolvedOwnerBotIdByCardBody = new WeakMap<object, string | null>()
/** Per-live-note-body immutable single ownerBotId (or null when mixed/absent), GC'd with the note. */
const resolvedOwnerBotIdByNoteBody = new WeakMap<object, string | null>()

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

function storeLookupStateFor(store: object): StoreLookupState {
  let state = storeLookupStateByStore.get(store)
  if (!state) {
    state = {
      cache: new Map(),
      inFlight: new Map(),
      activeBatches: 0,
      queue: []
    }
    storeLookupStateByStore.set(store, state)
  }
  return state
}

function pumpStoreQueue(state: StoreLookupState): void {
  while (state.activeBatches < MAX_CONCURRENT_OWNER_BATCHES && state.queue.length > 0) {
    const next = state.queue.shift()!
    const liveUids = next.uids.filter((uid) => {
      const entry = next.entries.get(uid)
      return entry !== undefined && !entry.cancelled && entry.waiters > 0
    })
    if (liveUids.length === 0) {
      for (const [uid, entry] of next.entries) {
        if (state.inFlight.get(uid) === entry) {
          state.inFlight.delete(uid)
        }
        entry.resolve(null)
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
  if (entry.waiters === 0 && !entry.dispatched) {
    entry.cancelled = true
    if (state.inFlight.get(uid) === entry) {
      state.inFlight.delete(uid)
    }
    entry.resolve(null)
  }
}

function awaitWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T | null> {
  if (signal.aborted) {
    return Promise.resolve(null)
  }
  return new Promise<T | null>((resolve) => {
    let settled = false
    const onAbort = () => {
      if (settled) {
        return
      }
      settled = true
      resolve(null)
    }
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        if (settled) {
          return
        }
        settled = true
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      () => {
        if (settled) {
          return
        }
        settled = true
        signal.removeEventListener('abort', onAbort)
        resolve(null)
      }
    )
  })
}

/** Normalize only the distinct bot IDs actually resolved from item rows; skips catalog work when none resolved. */
function resolveCatalogOwners(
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
function singleOwnerBotIdForUids(
  uids: readonly string[],
  ownerByUid: ReadonlyMap<string, string | null>
): string | null {
  if (uids.length === 0) {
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
  return botId
}

/** Single owning bot only when every referenced item resolves to the exact same bot in the catalog. */
function singleOwnerForUids(
  uids: readonly string[],
  ownerByUid: ReadonlyMap<string, string | null>,
  catalog: ReadonlyMap<string, BotItemOwner>
): BotItemOwner | null {
  const botId = singleOwnerBotIdForUids(uids, ownerByUid)
  return botId ? (catalog.get(botId) ?? null) : null
}

/** Bounded timeout + abort-aware store open and coalesced owner lookup; never admits work after expiry/abort. */
async function readOwnerByUid(
  existingStore: BotItemOwnerProjectionDeps['existingStore'],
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
      } else if (uncached.length < MAX_LEGACY_ITEM_UIDS) {
        uncached.push(uid)
      }
    }
    if (uncached.length > 0 && !localAbort.signal.aborted) {
      const batchEntries = new Map<string, SharedUidLookup>()
      for (const uid of uncached) {
        let resolve!: (value: string | null) => void
        const promise = new Promise<string | null>((res) => {
          resolve = res
        })
        const entry: SharedUidLookup = {
          promise,
          resolve,
          waiters: 1,
          dispatched: false,
          cancelled: false
        }
        state.inFlight.set(uid, entry)
        batchEntries.set(uid, entry)
        watched.push({ state, uid, entry })
        pending.push({ uid, entry })
      }
      const batch: PendingOwnerBatch = {
        uids: uncached,
        entries: batchEntries,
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
                batchEntries.get(uid)?.resolve(null)
              }
            } finally {
              for (const [uid, entry] of batchEntries) {
                if (state.inFlight.get(uid) === entry) {
                  state.inFlight.delete(uid)
                }
                entry.resolve(null)
              }
              state.activeBatches = Math.max(0, state.activeBatches - 1)
              pumpStoreQueue(state)
            }
          })()
        }
      }
      state.queue.push(batch)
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
        result.set(uid, settled[index] ?? null)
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
    const catalog = resolveCatalogOwners(deps.bots, ownerByUid.values())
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

/** Resolve the single owning bot for a legacy item-mail `from` (e.g. when saving a human edit). */
export async function resolveLegacyItemMailOwner(
  from: AgentMessageSource | undefined,
  deps: BotItemOwnerProjectionDeps
): Promise<BotItemOwner | null> {
  const ids = legacyQueuedMailIds(from)
  if (!ids) {
    return null
  }
  const mailUids = resolveMailUids(deps.getOrchestrationDb(), ids)
  const uids: string[] = []
  for (const id of ids) {
    const found = mailUids.get(id)
    if (!found || found.length === 0) {
      return null
    }
    uids.push(...found)
  }
  const uniqueUids = [...new Set(uids)]
  const ownerByUid = await readOwnerByUid(deps.existingStore, uniqueUids)
  if (!ownerByUid) {
    return null
  }
  const catalog = resolveCatalogOwners(deps.bots, ownerByUid.values())
  return singleOwnerForUids(uniqueUids, ownerByUid, catalog)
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
  db: BotItemOwnerMailReader | null,
  mailIds: readonly string[],
  signal?: AbortSignal
): Map<string, readonly string[]> {
  const result = new Map<string, readonly string[]>()
  if (!db || mailIds.length === 0 || signal?.aborted) {
    return result
  }
  const cache = mailUidsCacheFor(db.key)
  const start = (mailCursorByDb.get(db.key) ?? 0) % mailIds.length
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
    mailCursorByDb.set(db.key, nextCursor)
  }
  return result
}

type PreparedLegacyCards = {
  unresolvedCardIds: Map<string, string[]>
  mailUids: Map<string, readonly string[]>
  memoizedBotIds: Map<string, string | null>
  neededUids: Set<string>
}

function prepareLegacyCards(
  cards: readonly AgentSessionQueuedMessage[],
  db: BotItemOwnerMailReader | null,
  signal?: AbortSignal
): PreparedLegacyCards {
  const unresolvedCardIds = new Map<string, string[]>()
  const memoizedBotIds = new Map<string, string | null>()
  const uniqueMailIds = new Set<string>()
  for (const card of cards) {
    const ids = legacyQueuedMailIds(card.body.from)
    if (!ids) {
      continue
    }
    if (resolvedOwnerBotIdByCardBody.has(card.body)) {
      memoizedBotIds.set(card.messageId, resolvedOwnerBotIdByCardBody.get(card.body) ?? null)
      continue
    }
    unresolvedCardIds.set(card.messageId, ids)
    for (const id of ids) {
      uniqueMailIds.add(id)
    }
  }
  const mailUids =
    uniqueMailIds.size > 0
      ? resolveMailUids(db, [...uniqueMailIds], signal)
      : new Map<string, readonly string[]>()
  const neededUids = new Set<string>()
  for (const list of mailUids.values()) {
    for (const uid of list) {
      neededUids.add(uid)
    }
  }
  return { unresolvedCardIds, mailUids, memoizedBotIds, neededUids }
}

function finalizeCardOwnerBotIds(
  cards: readonly AgentSessionQueuedMessage[],
  prepared: PreparedLegacyCards,
  ownerByUid: ReadonlyMap<string, string | null> | null
): Map<string, string | null> {
  const resolved = new Map<string, string | null>(prepared.memoizedBotIds)
  for (const card of cards) {
    const ids = prepared.unresolvedCardIds.get(card.messageId)
    if (!ids) {
      continue
    }
    let complete = true
    const uids: string[] = []
    for (const id of ids) {
      if (!prepared.mailUids.has(id)) {
        complete = false
        break
      }
      const found = prepared.mailUids.get(id)!
      if (found.length === 0) {
        uids.length = 0
        break
      }
      uids.push(...found)
    }
    if (!complete) {
      continue
    }
    if (uids.length === 0) {
      resolvedOwnerBotIdByCardBody.set(card.body, null)
      resolved.set(card.messageId, null)
      continue
    }
    if (!ownerByUid) {
      continue
    }
    const uniqueUids = [...new Set(uids)]
    if (!uniqueUids.every((uid) => ownerByUid.has(uid))) {
      continue
    }
    const botId = singleOwnerBotIdForUids(uniqueUids, ownerByUid)
    resolvedOwnerBotIdByCardBody.set(card.body, botId)
    resolved.set(card.messageId, botId)
  }
  return resolved
}

function applyQueuedItemOwners(
  cards: readonly AgentSessionQueuedMessage[],
  cardBotIds: ReadonlyMap<string, string | null>,
  catalog: ReadonlyMap<string, BotItemOwner>
): AgentSessionQueuedMessage[] | null {
  if (catalog.size === 0) {
    return null
  }
  let changed = false
  const next = cards.map((card) => {
    const botId = cardBotIds.get(card.messageId)
    const owner = botId ? catalog.get(botId) : undefined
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

function finalizeNoteOwnerBotIds(
  items: readonly AgentJournalRenderItem[],
  ownerByUid: ReadonlyMap<string, string | null> | null
): Map<object, string | null> {
  const resolved = new Map<object, string | null>()
  for (const item of items) {
    if (!isLegacyNoteMissingOwner(item) || item.body.kind !== 'bot-item-note') {
      continue
    }
    if (resolvedOwnerBotIdByNoteBody.has(item.body)) {
      resolved.set(item.body, resolvedOwnerBotIdByNoteBody.get(item.body) ?? null)
      continue
    }
    if (!ownerByUid) {
      continue
    }
    const uniqueUids = [...new Set(item.body.entries.map((entry) => entry.uid))]
    if (!uniqueUids.every((uid) => ownerByUid.has(uid))) {
      continue
    }
    const botId = singleOwnerBotIdForUids(uniqueUids, ownerByUid)
    resolvedOwnerBotIdByNoteBody.set(item.body, botId)
    resolved.set(item.body, botId)
  }
  return resolved
}

function applyNoteOwners(
  items: readonly AgentJournalRenderItem[],
  noteBotIds: ReadonlyMap<object, string | null>,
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
    const botId = noteBotIds.get(item.body)
    const owner = botId ? catalog.get(botId) : undefined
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
  const preparedCards = legacyCards
    ? prepareLegacyCards(cards, deps.getOrchestrationDb())
    : {
        unresolvedCardIds: new Map<string, string[]>(),
        mailUids: new Map<string, readonly string[]>(),
        memoizedBotIds: new Map<string, string | null>(),
        neededUids: new Set<string>()
      }
  const uids = new Set<string>(preparedCards.neededUids)
  if (legacyNotes) {
    for (const item of result.page.items) {
      if (
        !isLegacyNoteMissingOwner(item) ||
        item.body.kind !== 'bot-item-note' ||
        resolvedOwnerBotIdByNoteBody.has(item.body)
      ) {
        continue
      }
      for (const entry of item.body.entries) {
        uids.add(entry.uid)
      }
    }
  }
  const ownerByUid =
    uids.size > 0 ? await readOwnerByUid(deps.existingStore, [...uids]) : null
  const cardBotIds = legacyCards ? finalizeCardOwnerBotIds(cards, preparedCards, ownerByUid) : new Map<string, string | null>()
  const noteBotIds = legacyNotes ? finalizeNoteOwnerBotIds(result.page.items, ownerByUid) : new Map<object, string | null>()
  const catalog = resolveCatalogOwners(deps.bots, [...cardBotIds.values(), ...noteBotIds.values()])
  if (catalog.size === 0) {
    return result
  }
  const nextCards = legacyCards ? applyQueuedItemOwners(cards, cardBotIds, catalog) : null
  const nextItems = legacyNotes ? applyNoteOwners(result.page.items, noteBotIds, catalog) : null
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
  const prepared = prepareLegacyCards(publication.queuedMessages, deps.getOrchestrationDb(), signal)
  if (signal?.aborted) {
    return publication
  }
  const ownerByUid =
    prepared.neededUids.size > 0
      ? await readOwnerByUid(deps.existingStore, [...prepared.neededUids], signal)
      : null
  if (signal?.aborted) {
    return publication
  }
  const cardBotIds = finalizeCardOwnerBotIds(publication.queuedMessages, prepared, ownerByUid)
  const catalog = resolveCatalogOwners(deps.bots, cardBotIds.values())
  const nextCards = applyQueuedItemOwners(publication.queuedMessages, cardBotIds, catalog)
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
    if (
      !isLegacyNoteMissingOwner(item) ||
      item.body.kind !== 'bot-item-note' ||
      resolvedOwnerBotIdByNoteBody.has(item.body)
    ) {
      continue
    }
    for (const entry of item.body.entries) {
      uids.add(entry.uid)
    }
  }
  const ownerByUid =
    uids.size > 0 ? await readOwnerByUid(deps.existingStore, [...uids], signal) : null
  if (signal?.aborted) {
    return event
  }
  const noteBotIds = finalizeNoteOwnerBotIds(items, ownerByUid)
  const catalog = resolveCatalogOwners(deps.bots, noteBotIds.values())
  const nextItems = applyNoteOwners(items, noteBotIds, catalog)
  if (!nextItems) {
    return event
  }
  if (event.type === 'snapshot' || event.type === 'reset') {
    return { ...event, page: { ...event.page, items: nextItems } }
  }
  if (event.type === 'batch') {
    return { ...event, batch: { ...event.batch, items: nextItems } }
  }
  return event
}
