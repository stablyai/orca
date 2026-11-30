// Owning-bot projection for Orca-authored item mail (admission, legacy history/queue, legacy edit)
// and legacy passive item notes. Bounded, deduplicated, never mutates stored records.
import type {
  AgentSessionHistoryResult,
  AgentSessionSubscribeEvent
} from '../../shared/agent-session/agent-session-wire'
import type { AgentJournalRenderItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentMessageSource } from '../../shared/agent-session/journal/agent-session-message-source'
import type { AgentSessionQueuedMessage } from '../../shared/agent-session/requests/agent-session-queued-message-wire'
import { BOT_ITEM_MAIL_SENDER } from '../../shared/bots/bot-item-mail-sender'
import { BOT_ITEM_MAIL_ID_PREFIX } from '../../shared/bots/bot-item-note-runs'
import {
  botItemMailPayloadOwnerBotId,
  botItemMailPayloadUids,
  type BotItemOwner
} from '../../shared/bots/bot-item-owner'
import type { QueuePublication } from '../native-chat/agent-session-wire/delivery/structured-agent-session-queued-publication'
import type { StructuredMailItemOwner } from '../runtime/orchestration/mailbox/structured-pointer/structured-mailbox-pointer-host-contract'
import {
  botItemOwnerDepsForRuntime,
  clearDrainedSessionLegacyMemo,
  finalizeCardOwnerBotIds,
  legacyQueuedMailIds,
  prepareLegacyCards,
  resolveMailUidsChunked,
  type BotItemOwnerMailReader,
  type BotItemOwnerProjectionDeps
} from './bot-item-owner-mail-lookup'
import {
  readOwnerByUid,
  resolveCatalogOwners,
  singleOwnerBotIdForUids,
  singleOwnerForUids
} from './bot-item-owner-store-lookup'

export { botItemOwnerDepsForRuntime, type BotItemOwnerMailReader, type BotItemOwnerProjectionDeps }

/** Single total deadline across mail read + store open + owner read for explicit legacy edits. */
const LEGACY_EDIT_OWNER_TIMEOUT_MS = 2_000

function resolveSingleOwner(
  uids: readonly string[],
  ownerByUid: ReadonlyMap<string, string | null> | null,
  bots: BotItemOwnerProjectionDeps['bots']
): BotItemOwner | null {
  return ownerByUid
    ? singleOwnerForUids(uids, ownerByUid, resolveCatalogOwners(bots, ownerByUid.values()))
    : null
}

/** Admission-time enrichment for Orca-authored item mail; 0ms in-memory path for new mail, bounded fallback for legacy. */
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
    const payloadOwnerBotId = botItemMailPayloadOwnerBotId(message.payload)
    if (payloadOwnerBotId) {
      return resolveCatalogOwners(deps.bots, [payloadOwnerBotId]).get(payloadOwnerBotId) ?? null
    }
    const uids = botItemMailPayloadUids(message.payload)
    return uids.length > 0
      ? resolveSingleOwner(uids, await readOwnerByUid(deps.existingStore, uids), deps.bots)
      : null
  }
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
  const deadline = Date.now() + LEGACY_EDIT_OWNER_TIMEOUT_MS
  const db = (deps.getEditOrchestrationDb ?? deps.getOrchestrationDb)()
  const mailUids = await resolveMailUidsChunked(db, ids, undefined, LEGACY_EDIT_OWNER_TIMEOUT_MS)
  const uids: string[] = []
  for (const id of ids) {
    const found = mailUids.get(id)
    if (!found || found.length === 0) {
      return null
    }
    uids.push(...found)
  }
  const remainingMs = deadline - Date.now()
  if (remainingMs <= 0) {
    return null
  }
  const uniqueUids = [...new Set(uids)]
  return resolveSingleOwner(
    uniqueUids,
    await readOwnerByUid(deps.existingStore, uniqueUids, undefined, remainingMs),
    deps.bots
  )
}

function isLegacyNoteMissingOwner(item: AgentJournalRenderItem): boolean {
  return (
    item.body.kind === 'bot-item-note' &&
    item.body.owner === undefined &&
    (item.body.by === 'owner' || item.body.by === 'other-agent' || item.body.by === 'other-chat') &&
    item.body.entries.length > 0
  )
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
        from: { ...from, orchestration: { ...from.orchestration, itemOwner: owner } }
      }
    }
  })
  return changed ? next : null
}

function finalizeNoteOwnerBotIds(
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

function applyNoteOwners(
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

function collectLegacyNoteUids(items: readonly AgentJournalRenderItem[], uids: Set<string>): void {
  for (const item of items) {
    if (isLegacyNoteMissingOwner(item) && item.body.kind === 'bot-item-note') {
      for (const entry of item.body.entries) {
        uids.add(entry.uid)
      }
    }
  }
}

/** Enrich legacy queued item mail and legacy passive item notes on a history page without mutating storage. */
export async function projectBotItemOwnerHistory(
  result: AgentSessionHistoryResult,
  deps: BotItemOwnerProjectionDeps,
  sessionId?: string
): Promise<AgentSessionHistoryResult> {
  const cards = result.page.queuedMessages ?? []
  const legacyCards = cards.some((card) => legacyQueuedMailIds(card.body.from) !== null)
  const legacyNotes = result.page.items.some(isLegacyNoteMissingOwner)
  if (result.page.queuedMessages !== undefined && !legacyCards) {
    clearDrainedSessionLegacyMemo(deps.getOrchestrationDb, sessionId)
  }
  if (!legacyCards && !legacyNotes) {
    return result
  }
  const preparedCards = legacyCards
    ? await prepareLegacyCards(cards, deps.getOrchestrationDb(), sessionId)
    : null
  const uids = new Set<string>(preparedCards?.neededUids ?? [])
  if (legacyNotes) {
    collectLegacyNoteUids(result.page.items, uids)
  }
  const ownerByUid = uids.size > 0 ? await readOwnerByUid(deps.existingStore, [...uids]) : null
  const cardBotIds = preparedCards
    ? finalizeCardOwnerBotIds(cards, preparedCards, ownerByUid)
    : new Map<string, string | null>()
  const noteBotIds = legacyNotes
    ? finalizeNoteOwnerBotIds(result.page.items, ownerByUid)
    : new Map<AgentJournalRenderItem['body'], string | null>()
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
  sessionId?: string,
  signal?: AbortSignal
): Promise<QueuePublication> {
  if (signal?.aborted) {
    return publication
  }
  if (!publication.queuedMessages.some((card) => legacyQueuedMailIds(card.body.from) !== null)) {
    clearDrainedSessionLegacyMemo(deps.getOrchestrationDb, sessionId)
    return publication
  }
  const prepared = await prepareLegacyCards(
    publication.queuedMessages,
    deps.getOrchestrationDb(),
    sessionId,
    signal
  )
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
  collectLegacyNoteUids(items, uids)
  const ownerByUid =
    uids.size > 0 ? await readOwnerByUid(deps.existingStore, [...uids], signal) : null
  if (signal?.aborted) {
    return event
  }
  const noteBotIds = finalizeNoteOwnerBotIds(items, ownerByUid)
  const nextItems = applyNoteOwners(
    items,
    noteBotIds,
    resolveCatalogOwners(deps.bots, noteBotIds.values())
  )
  if (!nextItems) {
    return event
  }
  if (event.type === 'batch') {
    return { ...event, batch: { ...event.batch, items: nextItems } }
  }
  if (event.type === 'snapshot' || event.type === 'reset') {
    return { ...event, page: { ...event.page, items: nextItems } }
  }
  return event
}
