// Owning-bot projection for Orca-authored item mail (admission, legacy history/queue, legacy edit)
// and legacy passive item notes. Bounded, deduplicated, never mutates stored records.
import type {
  AgentSessionHistoryResult,
  AgentSessionSubscribeEvent
} from '../../shared/agent-session/agent-session-wire'
import type { AgentJournalRenderItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentMessageSource } from '../../shared/agent-session/journal/agent-session-message-source'
import { BOT_ITEM_MAIL_SENDER } from '../../shared/bots/bot-item-mail-sender'
import { BOT_ITEM_MAIL_ID_PREFIX } from '../../shared/bots/bot-item-note-runs'
import { botItemMailPayloadUids, type BotItemOwner } from '../../shared/bots/bot-item-owner'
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
  coalesceNoteItemsProjection,
  coalesceQueueProjection,
  hasActiveQueueProjection,
  readProjectedNoteItemsMemo,
  readProjectedQueueMemo,
  writeProjectedNoteItemsMemo,
  writeProjectedQueueMemo
} from './bot-item-owner-projection-cache'
import {
  applyNoteOwners,
  applyQueuedItemOwners,
  collectLegacyNoteUids,
  finalizeNoteOwnerBotIds,
  isLegacyNoteMissingOwner,
  knownItemMailOwnerBotId,
  knownSingleItemMailOwnerBotId,
  readOwnerByUid,
  resolveCatalogOwners,
  singleOwnerForUids
} from './bot-item-owner-store-lookup'

export { botItemOwnerDepsForRuntime, type BotItemOwnerMailReader, type BotItemOwnerProjectionDeps }

/** Single total deadline across mail read + store open + owner read for explicit legacy edits. */
const LEGACY_EDIT_OWNER_TIMEOUT_MS = 2_000
/** Single total deadline across mail read + owner lookup for best-effort legacy display projections. */
const DISPLAY_OWNER_TOTAL_TIMEOUT_MS = 50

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
    const knownOwnerBotId = knownItemMailOwnerBotId(message.id)
    if (knownOwnerBotId) {
      return resolveCatalogOwners(deps.bots, [knownOwnerBotId]).get(knownOwnerBotId) ?? null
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
  const rememberedBotId = knownSingleItemMailOwnerBotId(ids)
  if (rememberedBotId !== undefined) {
    return rememberedBotId
      ? (resolveCatalogOwners(deps.bots, [rememberedBotId]).get(rememberedBotId) ?? null)
      : null
  }
  const db = deps.getOrchestrationDb()
  if (!db) {
    return null
  }
  const deadline = Date.now() + LEGACY_EDIT_OWNER_TIMEOUT_MS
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
  const uniqueUids = [...new Set(uids)]
  return remainingMs > 0
    ? resolveSingleOwner(
        uniqueUids,
        await readOwnerByUid(deps.existingStore, uniqueUids, undefined, remainingMs),
        deps.bots
      )
    : null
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
  const deadline = Date.now() + DISPLAY_OWNER_TOTAL_TIMEOUT_MS
  const preparedCards = legacyCards
    ? await prepareLegacyCards(cards, deps.getOrchestrationDb(), sessionId)
    : null
  const uids = new Set<string>(preparedCards?.neededUids ?? [])
  if (legacyNotes) {
    collectLegacyNoteUids(result.page.items, uids)
  }
  const remainingMs = deadline - Date.now()
  const ownerByUid =
    uids.size > 0 && remainingMs > 0
      ? await readOwnerByUid(deps.existingStore, [...uids], undefined, remainingMs)
      : null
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
  const currentBots = deps.bots()
  const memoized = readProjectedQueueMemo(publication, currentBots)
  if (memoized) {
    return memoized
  }
  if (
    !hasActiveQueueProjection(publication, currentBots) &&
    !publication.queuedMessages.some((card) => legacyQueuedMailIds(card.body.from) !== null)
  ) {
    clearDrainedSessionLegacyMemo(deps.getOrchestrationDb, sessionId)
    writeProjectedQueueMemo(publication, currentBots, publication)
    return publication
  }
  return coalesceQueueProjection(
    publication,
    currentBots,
    async (sharedSignal) => {
      const deadline = Date.now() + DISPLAY_OWNER_TOTAL_TIMEOUT_MS
      const prepared = await prepareLegacyCards(
        publication.queuedMessages,
        deps.getOrchestrationDb(),
        sessionId,
        sharedSignal
      )
      if (sharedSignal.aborted) {
        return publication
      }
      const remainingMs = deadline - Date.now()
      const ownerByUid =
        prepared.neededUids.size > 0 && remainingMs > 0
          ? await readOwnerByUid(
              deps.existingStore,
              [...prepared.neededUids],
              sharedSignal,
              remainingMs
            )
          : null
      if (sharedSignal.aborted) {
        return publication
      }
      const cardBotIds = finalizeCardOwnerBotIds(publication.queuedMessages, prepared, ownerByUid)
      const nextCards = applyQueuedItemOwners(
        publication.queuedMessages,
        cardBotIds,
        resolveCatalogOwners(deps.bots, cardBotIds.values())
      )
      const result = nextCards ? { ...publication, queuedMessages: nextCards } : publication
      const allResolved = publication.queuedMessages.every(
        (card) => legacyQueuedMailIds(card.body.from) === null || cardBotIds.has(card.messageId)
      )
      if (allResolved) {
        writeProjectedQueueMemo(publication, deps.bots(), result)
      }
      return result
    },
    signal
  )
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
  if (!items) {
    return event
  }
  const currentBots = deps.bots()
  const memoized = readProjectedNoteItemsMemo(items, currentBots)
  if (memoized) {
    if (memoized === items) {
      return event
    }
    return event.type === 'batch'
      ? { ...event, batch: { ...event.batch, items: [...memoized] } }
      : event.type === 'snapshot' || event.type === 'reset'
        ? { ...event, page: { ...event.page, items: [...memoized] } }
        : event
  }
  if (!items.some(isLegacyNoteMissingOwner)) {
    return event
  }
  const projectedItems = await coalesceNoteItemsProjection(
    items,
    currentBots,
    async (sharedSignal) => {
      const uids = new Set<string>()
      collectLegacyNoteUids(items, uids)
      const ownerByUid =
        uids.size > 0 ? await readOwnerByUid(deps.existingStore, [...uids], sharedSignal) : null
      if (sharedSignal.aborted) {
        return items
      }
      const noteBotIds = finalizeNoteOwnerBotIds(items, ownerByUid)
      const nextItems = applyNoteOwners(
        items,
        noteBotIds,
        resolveCatalogOwners(deps.bots, noteBotIds.values())
      )
      const result = nextItems ?? items
      const allResolved = items.every(
        (item) => !isLegacyNoteMissingOwner(item) || noteBotIds.has(item.body)
      )
      if (allResolved) {
        writeProjectedNoteItemsMemo(items, deps.bots(), result)
      }
      return result
    },
    signal
  )
  if (projectedItems === items) {
    return event
  }
  return event.type === 'batch'
    ? { ...event, batch: { ...event.batch, items: [...projectedItems] } }
    : event.type === 'snapshot' || event.type === 'reset'
      ? { ...event, page: { ...event.page, items: [...projectedItems] } }
      : event
}
