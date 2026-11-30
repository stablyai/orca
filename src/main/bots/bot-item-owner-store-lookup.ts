// Store-scoped owning-bot lookup from the bots DB worker and owner-catalog resolution helpers.
import type { Bot } from '../../shared/bot-types'
import type { AgentJournalRenderItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import { normalizeBotItemOwner, type BotItemOwner } from '../../shared/bots/bot-item-owner'
import type { AgentSessionQueuedMessage } from '../../shared/agent-session/requests/agent-session-queued-message-wire'
import {
  awaitWithAbort,
  createCoalescedBatchState,
  lruGet,
  lruSet,
  readCoalescedBatches,
  type CoalescedBatchState
} from './bot-item-owner-batch-queue'

const ITEM_OWNER_READ_TIMEOUT_MS = 50
const MAX_LEGACY_ITEM_UIDS = 200
const MAX_CACHED_ITEM_OWNERS = 20_000
const MAX_REMEMBERED_MAIL_OWNERS = 2_000

type OwnerLookupStore = {
  ownerBotIds: (uids: readonly string[], signal?: AbortSignal) => Promise<Record<string, string>>
}

const storeLookupStateByStore = new WeakMap<OwnerLookupStore, CoalescedBatchState<string | null>>()
const catalogOwnersByList = new WeakMap<
  readonly Pick<Bot, 'id' | 'name'>[],
  Map<string, BotItemOwner>
>()
const recentItemMailOwnerBotId = new Map<string, string>()

export function applyQueuedItemOwners(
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
    for (const entry of from.orchestration.messages) {
      rememberItemMailOwnerBotId(entry.messageId, owner.botId)
    }
    changed = true
    return {
      ...card,
      body: {
        ...card.body,
        from: { ...from, orchestration: { ...from.orchestration, itemOwner: owner } }
      }
    }
  })
  return changed ? next : null
}

/** Record the owning bot ID when Orca inserts item mail so same-process admission skips payload parsing and worker I/O. */
export function rememberItemMailOwnerBotId(messageId: string, ownerBotId: string): void {
  if (messageId && ownerBotId) {
    lruSet(recentItemMailOwnerBotId, messageId, ownerBotId, MAX_REMEMBERED_MAIL_OWNERS)
  }
}

export function knownItemMailOwnerBotId(messageId: string): string | null {
  return lruGet(recentItemMailOwnerBotId, messageId) ?? null
}

/** Return the single remembered owner bot ID when every mail ID is already known and agrees. */
export function knownSingleItemMailOwnerBotId(ids: readonly string[]): string | null | undefined {
  let ownerBotId: string | null = null
  for (const id of ids) {
    const known = knownItemMailOwnerBotId(id)
    if (!known) {
      return undefined
    }
    if (ownerBotId === null) {
      ownerBotId = known
    } else if (ownerBotId !== known) {
      return null
    }
  }
  return ownerBotId ?? undefined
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
    async (batchUids, batchSignal) => {
      const fetched = await store.ownerBotIds(batchUids, batchSignal)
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

export function isLegacyNoteMissingOwner(item: AgentJournalRenderItem): boolean {
  return (
    item.body.kind === 'bot-item-note' &&
    item.body.owner === undefined &&
    (item.body.by === 'owner' || item.body.by === 'other-agent' || item.body.by === 'other-chat') &&
    item.body.entries.length > 0
  )
}

export function collectLegacyNoteUids(
  items: readonly AgentJournalRenderItem[],
  uids: Set<string>
): void {
  for (const item of items) {
    if (isLegacyNoteMissingOwner(item) && item.body.kind === 'bot-item-note') {
      for (const entry of item.body.entries) {
        uids.add(entry.uid)
      }
    }
  }
}

export function finalizeNoteOwnerBotIds(
  items: readonly AgentJournalRenderItem[],
  ownerByUid: ReadonlyMap<string, string | null> | null
): Map<AgentJournalRenderItem['body'], string | null> {
  const resolved = new Map<AgentJournalRenderItem['body'], string | null>()
  if (!ownerByUid) {
    return resolved
  }
  for (const item of items) {
    if (!isLegacyNoteMissingOwner(item) || item.body.kind !== 'bot-item-note') {
      continue
    }
    const uniqueUids = [...new Set(item.body.entries.map((entry) => entry.uid))]
    if (uniqueUids.every((uid) => ownerByUid.has(uid))) {
      resolved.set(item.body, singleOwnerBotIdForUids(uniqueUids, ownerByUid))
    }
  }
  return resolved
}

export function applyNoteOwners(
  items: readonly AgentJournalRenderItem[],
  noteBotIds: ReadonlyMap<AgentJournalRenderItem['body'], string | null>,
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
    return { ...item, body: { ...item.body, owner } }
  })
  return changed ? next : null
}
