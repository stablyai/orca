// Stores optional item-owner attribution in an additive nullable SQLite column (`item_owner_json`)
// instead of inside `payload_json`/`wire_json`, so older builds open the journal without
// `journal_read_only` while newer builds hydrate `owner`/`itemOwner` in O(1) from the same row.
import type {
  AgentJournalMessageItem,
  AgentJournalRenderItem
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  botItemMailOwner,
  isBotItemMailSource,
  readBotItemOwner,
  type BotItemOwner
} from '../../../../shared/bots/items/bot-item-owner'
import type { QueuedMessageRow } from '../queued-messages/queued-message-table'

function parseStoredOwnerJson(ownerJson: unknown): BotItemOwner | null {
  if (typeof ownerJson !== 'string' || ownerJson.length === 0) {
    return null
  }
  try {
    return readBotItemOwner(JSON.parse(ownerJson))
  } catch {
    return null
  }
}

function extractMessageBodyOwner(body: AgentJournalMessageItem): {
  body: AgentJournalMessageItem
  owner: BotItemOwner | null
} {
  const from = body.from
  const noticeOwner =
    from?.orchestration?.message === 'mail-notice' && from.orchestration.itemOwner !== undefined
      ? readBotItemOwner(from.orchestration.itemOwner)
      : null
  const hasNoticeOwnerKey =
    from?.orchestration?.message === 'mail-notice' && 'itemOwner' in from.orchestration
  const bodyOwner = body.itemOwner !== undefined ? readBotItemOwner(body.itemOwner) : null
  const hasBodyOwnerKey = 'itemOwner' in body
  if (!hasNoticeOwnerKey && !hasBodyOwnerKey) {
    return { body, owner: null }
  }
  const owner = noticeOwner ?? bodyOwner
  const { itemOwner: _dropBody, ...bodyRest } = body
  if (hasNoticeOwnerKey && from?.orchestration?.message === 'mail-notice') {
    const { itemOwner: _dropNotice, ...orchRest } = from.orchestration
    return {
      body: { ...bodyRest, from: { ...from, orchestration: orchRest } },
      owner
    }
  }
  return { body: bodyRest, owner }
}

function hydrateMessageBodyOwner(
  body: AgentJournalMessageItem,
  owner: BotItemOwner
): AgentJournalMessageItem {
  if (isBotItemMailSource(body.from) && body.from?.orchestration?.message === 'mail-notice') {
    return {
      ...body,
      from: {
        ...body.from,
        orchestration: { ...body.from.orchestration, itemOwner: owner }
      }
    }
  }
  return { ...body, itemOwner: owner }
}

/** Strip optional `owner`/`itemOwner` from an item before writing `payload_json`/`wire_json`. */
export function extractJournalItemOwner<T extends AgentJournalRenderItem>(
  item: T
): { item: T; ownerJson: string | null } {
  if (item.body.kind === 'bot-item-note' && 'owner' in item.body) {
    const owner = readBotItemOwner(item.body.owner)
    const { owner: _drop, ...bodyRest } = item.body
    return {
      item: { ...item, body: bodyRest },
      ownerJson: owner ? JSON.stringify(owner) : null
    }
  }
  if (item.body.kind === 'message') {
    const extracted = extractMessageBodyOwner(item.body)
    if (extracted.body !== item.body) {
      return {
        item: { ...item, body: extracted.body },
        ownerJson: extracted.owner ? JSON.stringify(extracted.owner) : null
      }
    }
  }
  return { item, ownerJson: null }
}

/** Hydrate `item_owner_json` onto a decoded message body (e.g. from `journal_queue_cards`). */
export function hydrateJournalMessageBodyOwner(
  body: AgentJournalMessageItem,
  ownerJson: unknown
): AgentJournalMessageItem {
  const owner = parseStoredOwnerJson(ownerJson)
  return owner ? hydrateMessageBodyOwner(body, owner) : body
}

/** Hydrate `item_owner_json` back onto a parsed `journal_items` row; no-op when null/absent. */
export function hydrateJournalItemOwner<T extends AgentJournalRenderItem>(
  item: T,
  ownerJson: unknown
): T {
  const owner = parseStoredOwnerJson(ownerJson)
  if (!owner) {
    return item
  }
  if (item.body.kind === 'bot-item-note') {
    return { ...item, body: { ...item.body, owner } }
  }
  if (item.body.kind === 'message') {
    return { ...item, body: hydrateMessageBodyOwner(item.body, owner) }
  }
  return item
}

/** Strip optional `itemOwner` from a queue card before writing `journal_queue_cards.payload_json`. */
export function extractJournalQueueCardOwner(card: QueuedMessageRow): {
  card: QueuedMessageRow
  ownerJson: string | null
} {
  const extracted = extractMessageBodyOwner(card.body)
  if (extracted.body === card.body) {
    return { card, ownerJson: null }
  }
  return {
    card: { ...card, body: extracted.body },
    ownerJson: extracted.owner ? JSON.stringify(extracted.owner) : null
  }
}

/** Hydrate `item_owner_json` back onto a parsed `journal_queue_cards` row; no-op when null/absent. */
export function hydrateJournalQueueCardOwner(
  card: QueuedMessageRow,
  ownerJson: unknown
): QueuedMessageRow {
  const owner = parseStoredOwnerJson(ownerJson)
  if (!owner) {
    return card
  }
  // Keep any existing notice owner if already present on an in-flight legacy payload.
  if (botItemMailOwner(card.body.from) || card.body.itemOwner) {
    return card
  }
  return { ...card, body: hydrateMessageBodyOwner(card.body, owner) }
}

/** Extra UTF-8 wire bytes added when `item_owner_json` is hydrated onto a serialized item. */
export function hydratedItemOwnerWireBytes(
  item: AgentJournalRenderItem,
  ownerJson: unknown
): number {
  if (typeof ownerJson !== 'string' || ownerJson.length === 0) {
    return 0
  }
  if (item.body.kind === 'bot-item-note') {
    // ,"owner":<json>
    return Buffer.byteLength(ownerJson, 'utf8') + 9
  }
  if (item.body.kind === 'message') {
    // ,"itemOwner":<json>
    return Buffer.byteLength(ownerJson, 'utf8') + 13
  }
  return 0
}
