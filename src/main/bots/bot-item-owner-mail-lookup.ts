// Legacy item-mail UID lookup and per-session pruned queue memoization (survives fresh SQLite reads).
import type { Bot } from '../../shared/bot-types'
import {
  orchestrationMailNotice,
  type AgentMessageSource
} from '../../shared/agent-session/journal/agent-session-message-source'
import type { AgentSessionQueuedMessage } from '../../shared/agent-session/requests/agent-session-queued-message-wire'
import { BOT_ITEM_MAIL_SENDER } from '../../shared/bots/bot-item-mail-sender'
import { BOT_ITEM_MAIL_ID_PREFIX } from '../../shared/bots/bot-item-note-runs'
import { botItemMailPayloadUids, isBotItemMailSource } from '../../shared/bots/bot-item-owner'
import type { BotItemMailPayloadRow } from '../runtime/orchestration/db/messages/bot-item-mail-payload-read'
import { orchestrationReader } from '../runtime/orchestration/db/reader-worker/orchestration-reader-client'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { BotItemsRemote } from './bot-items-ops'
import {
  createCoalescedBatchState,
  lruGet,
  readCoalescedBatches,
  type CoalescedBatchState
} from './bot-item-owner-batch-queue'
import { singleOwnerBotIdForUids } from './bot-item-owner-store-lookup'

const MAIL_READ_CHUNK_SIZE = 200
const MAX_CACHED_MAIL_UIDS = 20_000
const MAX_CACHED_SESSIONS = 2_000
const MAIL_READ_TIMEOUT_MS = 250

export type BotItemOwnerMailDbKey = {
  getMessageById: (id: string) => BotItemMailPayloadRow | null | undefined
}

export type BotItemOwnerMailReader = {
  /** Stable identity of the backing DB for cache scoping. */
  key: BotItemOwnerMailDbKey
  readMessages: (messageIds: readonly string[]) => Promise<Record<string, BotItemMailPayloadRow>>
}

export type BotItemOwnerProjectionDeps = {
  existingStore: () => Promise<Pick<BotItemsRemote, 'ownerBotIds'> | null>
  bots: () => readonly Pick<Bot, 'id' | 'name'>[]
  /** Already-open orchestration DB for display projections; never synchronously opens on cold chat-open. */
  getOrchestrationDb: () => BotItemOwnerMailReader | null
  /** Optional DB getter for explicit user-initiated edits that may open an existing orchestration DB. */
  getEditOrchestrationDb?: () => BotItemOwnerMailReader | null
}

function safeMailReader(
  readDb: () => ReturnType<OrcaRuntimeService['getOpenOrchestrationDb']>
): BotItemOwnerMailReader | null {
  try {
    const db = readDb()
    return db
      ? {
          key: db,
          readMessages: (messageIds) =>
            orchestrationReader().read(db, 'botItemMailPayloads', { messageIds })
        }
      : null
  } catch {
    return null
  }
}

export function botItemOwnerDepsForRuntime(
  runtime: Pick<
    OrcaRuntimeService,
    'botItems' | 'bots' | 'getOpenOrchestrationDb' | 'getExistingOrchestrationDb'
  >
): BotItemOwnerProjectionDeps {
  return {
    existingStore: () => runtime.botItems.existingStore(),
    bots: () => runtime.bots.list(),
    getOrchestrationDb: () => safeMailReader(() => runtime.getOpenOrchestrationDb()),
    getEditOrchestrationDb: () => safeMailReader(() => runtime.getExistingOrchestrationDb())
  }
}

const mailLookupStateByDb = new WeakMap<
  BotItemOwnerMailDbKey,
  CoalescedBatchState<readonly string[]>
>()
/** Per-session live-queue memo keyed by messageId, pruned to live queue IDs on every publication. */
const sessionQueueOwnersByDb = new WeakMap<
  BotItemOwnerMailDbKey,
  Map<string, Map<string, string | null>>
>()
/** Tracks sessions that currently hold a legacy-queue memo so ordinary sessions skip DB access. */
const sessionsWithLegacyMemo = new Set<string>()

function mailLookupStateFor(dbKey: BotItemOwnerMailDbKey): CoalescedBatchState<readonly string[]> {
  let state = mailLookupStateByDb.get(dbKey)
  if (!state) {
    state = createCoalescedBatchState<readonly string[]>()
    mailLookupStateByDb.set(dbKey, state)
  }
  return state
}

function sessionQueueCacheFor(
  dbKey: BotItemOwnerMailDbKey,
  sessionId: string
): Map<string, string | null> {
  let bySession = sessionQueueOwnersByDb.get(dbKey)
  if (!bySession) {
    bySession = new Map()
    sessionQueueOwnersByDb.set(dbKey, bySession)
  }
  let cache = lruGet(bySession, sessionId)
  if (!cache) {
    cache = new Map()
    if (bySession.size >= MAX_CACHED_SESSIONS) {
      const oldest = bySession.keys().next()
      if (!oldest.done) {
        bySession.delete(oldest.value)
        sessionsWithLegacyMemo.delete(oldest.value)
      }
    }
    bySession.set(sessionId, cache)
    sessionsWithLegacyMemo.add(sessionId)
  }
  return cache
}

/** Drop a session's legacy-queue memo when its queue drains or holds only ordinary cards; no-op for ordinary sessions. */
export function clearDrainedSessionLegacyMemo(
  getDb: () => BotItemOwnerMailReader | null,
  sessionId: string | undefined
): void {
  if (!sessionId || !sessionsWithLegacyMemo.has(sessionId)) {
    return
  }
  const db = getDb()
  if (!db) {
    return
  }
  sessionsWithLegacyMemo.delete(sessionId)
  sessionQueueOwnersByDb.get(db.key)?.delete(sessionId)
}

export function pruneSessionQueueOwners(
  db: BotItemOwnerMailReader | null,
  sessionId: string | undefined,
  cards: readonly AgentSessionQueuedMessage[],
  createIfMissing = false
): Map<string, string | null> | null {
  if (!db || !sessionId) {
    return null
  }
  const bySession = sessionQueueOwnersByDb.get(db.key)
  if (cards.length === 0) {
    bySession?.delete(sessionId)
    return null
  }
  const existing = bySession ? lruGet(bySession, sessionId) : undefined
  if (!existing && !createIfMissing) {
    return null
  }
  const cache = existing ?? sessionQueueCacheFor(db.key, sessionId)
  if (cache.size > 0) {
    const liveIds = new Set(cards.map((card) => card.messageId))
    for (const id of cache.keys()) {
      if (!liveIds.has(id)) {
        cache.delete(id)
      }
    }
    if (cache.size === 0 && !createIfMissing) {
      bySession?.delete(sessionId)
      return null
    }
  }
  return cache
}

export function legacyQueuedMailIds(from: AgentMessageSource | undefined): string[] | null {
  if (!isBotItemMailSource(from)) {
    return null
  }
  const notice = orchestrationMailNotice(from)
  if (!notice || notice.itemOwner !== undefined || !Array.isArray(notice.messages)) {
    return null
  }
  const ids: string[] = []
  for (const entry of notice.messages) {
    if (
      !entry ||
      typeof entry.messageId !== 'string' ||
      !entry.messageId.startsWith(BOT_ITEM_MAIL_ID_PREFIX)
    ) {
      return null
    }
    ids.push(entry.messageId)
  }
  return ids.length > 0 ? ids : null
}

/** Reads uncached legacy mail IDs off main via a 1-at-a-time coalesced, cancellable batch queue. */
export async function resolveMailUidsChunked(
  db: BotItemOwnerMailReader | null,
  mailIds: readonly string[],
  signal?: AbortSignal,
  timeoutMs = MAIL_READ_TIMEOUT_MS
): Promise<Map<string, readonly string[]>> {
  if (!db || mailIds.length === 0 || signal?.aborted) {
    return new Map()
  }
  const resolved = await readCoalescedBatches(
    mailLookupStateFor(db.key),
    mailIds,
    async (chunk) => {
      const rows = await db.readMessages(chunk)
      const mapped = new Map<string, readonly string[]>()
      for (const id of chunk) {
        const row = rows[id]
        mapped.set(
          id,
          row && row.from_handle === BOT_ITEM_MAIL_SENDER ? botItemMailPayloadUids(row.payload) : []
        )
      }
      return mapped
    },
    {
      maxBatchSize: MAIL_READ_CHUNK_SIZE,
      maxCache: MAX_CACHED_MAIL_UIDS,
      timeoutMs,
      signal
    }
  )
  return resolved ?? new Map()
}

export type PreparedLegacyCards = {
  unresolvedCardIds: Map<string, string[]>
  mailUids: Map<string, readonly string[]>
  memoizedBotIds: Map<string, string | null>
  neededUids: Set<string>
  sessionCache: Map<string, string | null> | null
}

export async function prepareLegacyCards(
  cards: readonly AgentSessionQueuedMessage[],
  db: BotItemOwnerMailReader | null,
  sessionId?: string,
  signal?: AbortSignal
): Promise<PreparedLegacyCards> {
  const sessionCache = pruneSessionQueueOwners(db, sessionId, cards, true)
  const unresolvedCardIds = new Map<string, string[]>()
  const memoizedBotIds = new Map<string, string | null>()
  const uniqueMailIds = new Set<string>()
  for (const card of cards) {
    const ids = legacyQueuedMailIds(card.body.from)
    if (!ids) {
      continue
    }
    if (sessionCache?.has(card.messageId)) {
      memoizedBotIds.set(card.messageId, sessionCache.get(card.messageId) ?? null)
      continue
    }
    unresolvedCardIds.set(card.messageId, ids)
    for (const id of ids) {
      uniqueMailIds.add(id)
    }
  }
  const mailUids =
    uniqueMailIds.size > 0
      ? await resolveMailUidsChunked(db, [...uniqueMailIds], signal)
      : new Map<string, readonly string[]>()
  const neededUids = new Set<string>()
  for (const list of mailUids.values()) {
    for (const uid of list) {
      neededUids.add(uid)
    }
  }
  return { unresolvedCardIds, mailUids, memoizedBotIds, neededUids, sessionCache }
}

export function finalizeCardOwnerBotIds(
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
      prepared.sessionCache?.set(card.messageId, null)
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
    prepared.sessionCache?.set(card.messageId, botId)
    resolved.set(card.messageId, botId)
  }
  return resolved
}
