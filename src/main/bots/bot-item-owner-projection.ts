// Authoritative owning-bot projection for Orca-authored item mail (at admission and on legacy reads)
// and legacy passive item notes. Bounded, deduplicated, never mutates stored records or blocks delivery.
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

export type BotItemOwnerProjectionDeps = {
  existingStore: () => Promise<Pick<BotItemsRemote, 'ownerBotIds'> | null>
  bots: () => readonly Pick<Bot, 'id' | 'name'>[]
  getOrchestrationDb: () => Pick<OrchestrationDb, 'getMessageById'> | null
}

function botCatalogIndex(bots: readonly Pick<Bot, 'id' | 'name'>[]): Map<string, BotItemOwner> {
  const index = new Map<string, BotItemOwner>()
  for (const bot of bots) {
    const owner = normalizeBotItemOwner(bot.id, bot.name)
    if (owner) {
      index.set(owner.botId, owner)
    }
  }
  return index
}

/** Single owning bot only when every referenced item resolves to the exact same bot in the catalog. */
function singleOwnerForUids(
  uids: readonly string[],
  ownerByUid: Record<string, string>,
  catalog: ReadonlyMap<string, BotItemOwner>
): BotItemOwner | null {
  if (uids.length === 0) {
    return null
  }
  let botId: string | null = null
  for (const uid of uids) {
    const found = ownerByUid[uid]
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

async function readOwnerByUid(
  existingStore: BotItemOwnerProjectionDeps['existingStore'],
  uids: readonly string[]
): Promise<Record<string, string> | null> {
  if (uids.length === 0) {
    return null
  }
  try {
    const store = await withTimeout(existingStore(), ITEM_OWNER_READ_TIMEOUT_MS, null)
    if (!store) {
      return null
    }
    return await withTimeout(
      (async () => store.ownerBotIds(uids))(),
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
    return singleOwnerForUids(uids, ownerByUid, botCatalogIndex(deps.bots()))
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
    (item.body.by === 'owner' || item.body.by === 'other-agent') &&
    item.body.entries.length > 0
  )
}

function resolveMailUids(
  db: Pick<OrchestrationDb, 'getMessageById'> | null,
  mailIds: readonly string[]
): Map<string, string[]> {
  const result = new Map<string, string[]>()
  if (!db || mailIds.length === 0) {
    return result
  }
  for (const id of mailIds.slice(0, MAX_LEGACY_MAIL_IDS)) {
    if (result.has(id)) {
      continue
    }
    try {
      const row = db.getMessageById(id)
      if (row && row.from_handle === BOT_ITEM_MAIL_SENDER) {
        result.set(id, botItemMailPayloadUids(row.payload))
      } else {
        result.set(id, [])
      }
    } catch {
      result.set(id, [])
    }
  }
  return result
}

function collectQueuedMailUids(
  cards: readonly AgentSessionQueuedMessage[],
  db: Pick<OrchestrationDb, 'getMessageById'> | null
): { mailUids: Map<string, string[]>; cardIds: Map<string, string[]> } {
  const cardIds = new Map<string, string[]>()
  const uniqueMailIds = new Set<string>()
  for (const card of cards) {
    const ids = legacyQueuedMailIds(card.body.from)
    if (!ids) {
      continue
    }
    cardIds.set(card.messageId, ids)
    for (const id of ids) {
      if (uniqueMailIds.size < MAX_LEGACY_MAIL_IDS) {
        uniqueMailIds.add(id)
      }
    }
  }
  return { mailUids: resolveMailUids(db, [...uniqueMailIds]), cardIds }
}

function withQueuedItemOwners(
  cards: readonly AgentSessionQueuedMessage[],
  cardIds: ReadonlyMap<string, string[]>,
  mailUids: ReadonlyMap<string, string[]>,
  ownerByUid: Record<string, string>,
  catalog: ReadonlyMap<string, BotItemOwner>
): AgentSessionQueuedMessage[] | null {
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
  ownerByUid: Record<string, string>,
  catalog: ReadonlyMap<string, BotItemOwner>
): AgentJournalRenderItem[] | null {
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
    : { mailUids: new Map<string, string[]>(), cardIds: new Map<string, string[]>() }
  const uids = new Set<string>()
  for (const list of mailUids.values()) {
    for (const uid of list) {
      if (uids.size < MAX_LEGACY_ITEM_UIDS) {
        uids.add(uid)
      }
    }
  }
  if (legacyNotes) {
    for (const item of result.page.items) {
      if (!isLegacyNoteMissingOwner(item) || item.body.kind !== 'bot-item-note') {
        continue
      }
      for (const entry of item.body.entries) {
        if (uids.size < MAX_LEGACY_ITEM_UIDS) {
          uids.add(entry.uid)
        }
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
  const catalog = botCatalogIndex(deps.bots())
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
  deps: BotItemOwnerProjectionDeps
): Promise<QueuePublication> {
  if (!publication.queuedMessages.some((card) => legacyQueuedMailIds(card.body.from) !== null)) {
    return publication
  }
  const { mailUids, cardIds } = collectQueuedMailUids(
    publication.queuedMessages,
    deps.getOrchestrationDb()
  )
  const uids = new Set<string>()
  for (const list of mailUids.values()) {
    for (const uid of list) {
      if (uids.size < MAX_LEGACY_ITEM_UIDS) {
        uids.add(uid)
      }
    }
  }
  if (uids.size === 0) {
    return publication
  }
  const ownerByUid = await readOwnerByUid(deps.existingStore, [...uids])
  if (!ownerByUid) {
    return publication
  }
  const nextCards = withQueuedItemOwners(
    publication.queuedMessages,
    cardIds,
    mailUids,
    ownerByUid,
    botCatalogIndex(deps.bots())
  )
  return nextCards ? { ...publication, queuedMessages: nextCards } : publication
}

/** Enrich legacy passive item notes on subscribe snapshots and batches without mutating cached rows. */
export async function projectBotItemOwnerSubscribeEvent(
  event: AgentSessionSubscribeEvent,
  deps: Pick<BotItemOwnerProjectionDeps, 'existingStore' | 'bots'>
): Promise<AgentSessionSubscribeEvent> {
  const items =
    event.type === 'snapshot' ? event.page.items : event.type === 'batch' ? event.items : null
  if (!items || !items.some(isLegacyNoteMissingOwner)) {
    return event
  }
  const uids = new Set<string>()
  for (const item of items) {
    if (!isLegacyNoteMissingOwner(item) || item.body.kind !== 'bot-item-note') {
      continue
    }
    for (const entry of item.body.entries) {
      if (uids.size < MAX_LEGACY_ITEM_UIDS) {
        uids.add(entry.uid)
      }
    }
  }
  if (uids.size === 0) {
    return event
  }
  const ownerByUid = await readOwnerByUid(deps.existingStore, [...uids])
  if (!ownerByUid) {
    return event
  }
  const nextItems = withNoteOwners(items, ownerByUid, botCatalogIndex(deps.bots()))
  if (!nextItems) {
    return event
  }
  return event.type === 'snapshot'
    ? { ...event, page: { ...event.page, items: nextItems } }
    : { ...event, items: nextItems }
}
