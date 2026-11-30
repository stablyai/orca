// Never shorten editable cards: send the longest whole prefix that fits so saving cannot lose hidden text.

import type {
  AgentSessionHistoryResult,
  AgentSessionSubscribeEvent
} from '../../../../../shared/agent-session/agent-session-wire'
import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionQueuedMessage } from '../../../../../shared/agent-session/requests/agent-session-queued-message-wire'
import { REMOTE_RUNTIME_MAX_OUTBOUND_JSON_BYTES } from '../../../../../shared/remote-runtime/remote-runtime-memory-limits'
import { BOUNDED_FRAME_CONTENT_BUDGET_BYTES } from '../history/agent-session-history-page-bounds'
import { jsonBytes } from '../history/json-string-shortening'
import type { QueuePublication } from '../../delivery/structured-agent-session-queued-publication'

const REMOTE_RPC_REPLY_OWNER_HEADROOM_BYTES = 16 * 1024

function hasOptionalItemOwner(card: AgentSessionQueuedMessage): boolean {
  const from = card.body.from
  return (
    card.itemOwner !== undefined ||
    card.body.itemOwner !== undefined ||
    (from?.orchestration?.message === 'mail-notice' && from.orchestration.itemOwner !== undefined)
  )
}

function stripOptionalItemOwner(
  cards: readonly AgentSessionQueuedMessage[]
): { cards: AgentSessionQueuedMessage[]; savedBytes: number } | null {
  if (!cards.some(hasOptionalItemOwner)) {
    return null
  }
  let savedBytes = 0
  const stripped = cards.map((card) => {
    const from = card.body.from
    const hasCardOwner = card.itemOwner !== undefined
    const hasBodyOwner = card.body.itemOwner !== undefined
    const hasNoticeOwner =
      from?.orchestration?.message === 'mail-notice' && from.orchestration.itemOwner !== undefined
    if (!hasCardOwner && !hasBodyOwner && !hasNoticeOwner) {
      return card
    }
    if (hasCardOwner) {
      savedBytes += jsonBytes({ itemOwner: card.itemOwner }) - 1
    }
    if (hasBodyOwner) {
      savedBytes += jsonBytes({ itemOwner: card.body.itemOwner }) - 1
    }
    if (hasNoticeOwner && from?.orchestration?.message === 'mail-notice') {
      savedBytes += jsonBytes({ itemOwner: from.orchestration.itemOwner }) - 1
    }
    const { itemOwner: _cardOwner, ...cardRest } = card
    const { itemOwner: _bodyOwner, ...bodyRest } = card.body
    if (!hasNoticeOwner || !from || from.orchestration?.message !== 'mail-notice') {
      return { ...cardRest, body: bodyRest }
    }
    const { itemOwner: _noticeOwner, ...orchRest } = from.orchestration
    return { ...cardRest, body: { ...bodyRest, from: { ...from, orchestration: orchRest } } }
  })
  return savedBytes > 0 ? { cards: stripped, savedBytes } : null
}

export function boundedQueuePublication(publication: QueuePublication): QueuePublication {
  const cards = publication.queuedMessages
  const totalBytes = jsonBytes(cards)
  if (totalBytes <= BOUNDED_FRAME_CONTENT_BUDGET_BYTES) {
    return publication
  }
  // Drop optional display-only itemOwner metadata before ever dropping a trailing editable card.
  const stripped = stripOptionalItemOwner(cards)
  const candidate = stripped ? stripped.cards : cards
  if (stripped && totalBytes - stripped.savedBytes <= BOUNDED_FRAME_CONTENT_BUDGET_BYTES) {
    return { ...publication, queuedMessages: candidate }
  }
  let fits = 0
  let fitsNot = candidate.length
  while (fitsNot - fits > 1) {
    const middle = Math.floor((fits + fitsNot) / 2)
    if (jsonBytes(candidate.slice(0, middle)) <= BOUNDED_FRAME_CONTENT_BUDGET_BYTES) {
      fits = middle
    } else {
      fitsNot = middle
    }
  }
  return { ...publication, queuedMessages: candidate.slice(0, fits) }
}

function hasOptionalNoteOwner(item: AgentJournalRenderItem): boolean {
  return item.body.kind === 'bot-item-note' && item.body.owner !== undefined
}

function stripOptionalNoteOwners(
  items: readonly AgentJournalRenderItem[]
): AgentJournalRenderItem[] {
  return items.map((item) => {
    if (item.body.kind !== 'bot-item-note' || item.body.owner === undefined) {
      return item
    }
    const { owner: _owner, ...rest } = item.body
    return { ...item, body: rest }
  })
}

const REMOTE_RPC_REPLY_OWNER_BUDGET =
  REMOTE_RUNTIME_MAX_OUTBOUND_JSON_BYTES - REMOTE_RPC_REPLY_OWNER_HEADROOM_BYTES

/** Drop optional display-only itemOwner/owner metadata if keeping it would push a history reply past the remote RPC limit. */
export function trimHistoryOptionalItemOwnerForOutboundLimit(
  result: AgentSessionHistoryResult
): AgentSessionHistoryResult {
  const cards = result.page.queuedMessages
  const hasCardOwners = cards?.some(hasOptionalItemOwner) ?? false
  const hasNoteOwners = result.page.items.some(hasOptionalNoteOwner)
  if ((!hasCardOwners && !hasNoteOwners) || jsonBytes(result) <= REMOTE_RPC_REPLY_OWNER_BUDGET) {
    return result
  }
  const nextCards = hasCardOwners && cards ? stripOptionalItemOwner(cards)?.cards : undefined
  const nextItems = hasNoteOwners ? stripOptionalNoteOwners(result.page.items) : undefined
  return {
    ...result,
    page: {
      ...result.page,
      ...(nextCards ? { queuedMessages: nextCards } : {}),
      ...(nextItems ? { items: nextItems } : {})
    }
  }
}

/** Drop optional display-only itemOwner/owner metadata if keeping it would push a subscribe frame past the remote RPC limit. */
export function trimSubscribeEventOptionalItemOwnerForOutboundLimit(
  event: AgentSessionSubscribeEvent
): AgentSessionSubscribeEvent {
  if (event.type === 'snapshot' || event.type === 'reset') {
    const cards = event.page.queuedMessages
    const hasCardOwners = cards?.some(hasOptionalItemOwner) ?? false
    const hasNoteOwners = event.page.items.some(hasOptionalNoteOwner)
    if ((!hasCardOwners && !hasNoteOwners) || jsonBytes(event) <= REMOTE_RPC_REPLY_OWNER_BUDGET) {
      return event
    }
    const nextCards = hasCardOwners && cards ? stripOptionalItemOwner(cards)?.cards : undefined
    const nextItems = hasNoteOwners ? stripOptionalNoteOwners(event.page.items) : undefined
    return {
      ...event,
      page: {
        ...event.page,
        ...(nextCards ? { queuedMessages: nextCards } : {}),
        ...(nextItems ? { items: nextItems } : {})
      }
    }
  }
  if (event.type === 'batch') {
    const cards = event.queuedMessages
    const hasCardOwners = cards?.some(hasOptionalItemOwner) ?? false
    const hasNoteOwners = event.batch.items.some(hasOptionalNoteOwner)
    if ((!hasCardOwners && !hasNoteOwners) || jsonBytes(event) <= REMOTE_RPC_REPLY_OWNER_BUDGET) {
      return event
    }
    const nextCards = hasCardOwners && cards ? stripOptionalItemOwner(cards)?.cards : undefined
    const nextItems = hasNoteOwners ? stripOptionalNoteOwners(event.batch.items) : undefined
    return {
      ...event,
      ...(nextCards ? { queuedMessages: nextCards } : {}),
      ...(nextItems ? { batch: { ...event.batch, items: nextItems } } : {})
    }
  }
  return event
}
