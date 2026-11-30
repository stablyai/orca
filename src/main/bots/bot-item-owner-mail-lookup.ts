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
  awaitWithAbort,
  lruGet,
  lruSet,
  singleOwnerBotIdForUids
} from './bot-item-owner-store-lookup'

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
  getOrchestrationDb: () => BotItemOwnerMailReader | null
}

export function botItemOwnerDepsForRuntime(
  runtime: Pick<OrcaRuntimeService, 'botItems' | 'bots' | 'getExistingOrchestrationDb'>
): BotItemOwnerProjectionDeps {
  return {
    existingStore: () => runtime.botItems.existingStore(),
    bots: () => runtime.bots.list(),
    getOrchestrationDb: () => {
      try {
        const db = runtime.getExistingOrchestrationDb()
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
  }
}

const mailUidsCacheByDb = new WeakMap<BotItemOwnerMailDbKey, Map<string, readonly string[]>>()
/** Per-session live-queue memo keyed by messageId, pruned to live queue IDs on every publication. */
const sessionQueueOwnersByDb = new WeakMap<
  BotItemOwnerMailDbKey,
  Map<string, Map<string, string | null>>
>()
/** Tracks sessions that currently hold a legacy-queue memo so ordinary sessions skip DB access. */
const sessionsWithLegacyMemo = new Set<string>()

function mailUidsCacheFor(dbKey: BotItemOwnerMailDbKey): Map<string, readonly string[]> {
  let cache = mailUidsCacheByDb.get(dbKey)
  if (!cache) {
    cache = new Map()
    mailUidsCacheByDb.set(dbKey, cache)
  }
  return cache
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
  if (!notice || notice.itemOwner !== undefined) {
    return null
  }
  const ids = notice.messages.map((entry) => entry.messageId)
  return ids.length > 0 && ids.every((id) => id.startsWith(BOT_ITEM_MAIL_ID_PREFIX)) ? ids : null
}

/** Reads uncached legacy mail IDs off main in batched chunks, honoring abort and timeout. */
export async function resolveMailUidsChunked(
  db: BotItemOwnerMailReader | null,
  mailIds: readonly string[],
  signal?: AbortSignal
): Promise<Map<string, readonly string[]>> {
  const result = new Map<string, readonly string[]>()
  if (!db || mailIds.length === 0 || signal?.aborted) {
    return result
  }
  const cache = mailUidsCacheFor(db.key)
  const uncached: string[] = []
  const seen = new Set<string>()
  for (const id of mailIds) {
    if (seen.has(id)) {
      continue
    }
    seen.add(id)
    const cached = lruGet(cache, id)
    if (cached !== undefined) {
      result.set(id, cached)
    } else {
      uncached.push(id)
    }
  }
  if (uncached.length === 0) {
    return result
  }
  const localAbort = new AbortController()
  const onCallerAbort = () => localAbort.abort()
  signal?.addEventListener('abort', onCallerAbort, { once: true })
  const timer = setTimeout(() => localAbort.abort(), MAIL_READ_TIMEOUT_MS)
  try {
    for (
      let offset = 0;
      offset < uncached.length && !localAbort.signal.aborted;
      offset += MAIL_READ_CHUNK_SIZE
    ) {
      const chunk = uncached.slice(offset, offset + MAIL_READ_CHUNK_SIZE)
      const rows = await awaitWithAbort(db.readMessages(chunk), localAbort.signal)
      if (!rows || localAbort.signal.aborted) {
        break
      }
      for (const id of chunk) {
        const row = rows[id]
        const uids =
          row && row.from_handle === BOT_ITEM_MAIL_SENDER ? botItemMailPayloadUids(row.payload) : []
        lruSet(cache, id, uids, MAX_CACHED_MAIL_UIDS)
        result.set(id, uids)
      }
    }
  } catch {
    // Transient read error: omit uncached entries so a later read can retry.
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onCallerAbort)
  }
  return result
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
