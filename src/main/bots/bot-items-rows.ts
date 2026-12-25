// Item rows as SQLite holds them, read loosely: a field a later build wrote, or one it can't read,
// falls back instead of throwing.
import { resolve } from 'node:path'
import type { SqliteRow } from '../sqlite/sqlite-statement'
import {
  BOT_ITEM_EVENT_KINDS,
  BOT_ITEM_LINK_KINDS,
  BOT_ITEM_STATUSES,
  botItemEventId,
  type BotItemActor,
  type BotItemEvent,
  type BotItemChatKind,
  type BotItemStatus
} from '../../shared/bots/bot-items'
import type { BotItemOrigin } from '../../shared/bots/bot-item-origin'
import type {
  BotItemEventRecord,
  BotItemLinkRecord,
  BotItemMadeBy,
  BotItemReassignTarget,
  BotItemRecord,
  BotItemSource
} from './bot-items-schema'

const ITEM_FIELDS = [
  'uid',
  'number',
  'owner_bot_id',
  'assignee_kind',
  'reassign_event',
  'chat_id',
  'source',
  'made_by',
  'acts_for_accounts',
  'title',
  'description',
  'done_means',
  'status',
  'question_event',
  'wait_event',
  'close_note',
  'snoozed_until',
  'version',
  'last_event_id',
  'last_activity_at',
  'created_at',
  'updated_at',
  'closed_at',
  'others_last_event_id'
]
const BOT_ITEM_EVENT_COLUMNS = 'id, item_uid, kind, actor, data, created_at'

const CURRENT_COLUMNS = {
  item: ITEM_FIELDS.join(', '),
  items: ITEM_FIELDS.map((field) => `items.${field}`).join(', '),
  joined: ITEM_FIELDS.map((field) => `i.${field}`).join(', '),
  link: 'item_uid, kind, ref, added_event',
  event: BOT_ITEM_EVENT_COLUMNS
}
const NEWER_COLUMNS = { item: '*', items: 'items.*', joined: 'i.*', link: '*', event: '*' }

// A newer build may have renamed a column. Keep reading the fields its rows still supply.
export function itemColumns(currentSchema: boolean) {
  return currentSchema ? CURRENT_COLUMNS : NEWER_COLUMNS
}

export function text(row: SqliteRow, column: string): string {
  const value = row[column]
  return typeof value === 'string' ? value : String(value ?? '')
}

export function optionalText(row: SqliteRow, column: string): string | null {
  const value = row[column]
  return typeof value === 'string' ? value : null
}

export function integer(row: SqliteRow, column: string): number {
  const value = row[column]
  return typeof value === 'number' ? value : typeof value === 'bigint' ? Number(value) : 0
}

export function optionalInteger(row: SqliteRow, column: string): number | null {
  const value = row[column]
  return typeof value === 'number' ? value : typeof value === 'bigint' ? Number(value) : null
}

export function json(row: SqliteRow, column: string): unknown {
  const raw = optionalText(row, column)
  if (raw === null) {
    return null
  }
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? { ...value } : null
}

function str(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

export function statusOf(value: unknown): BotItemStatus {
  return BOT_ITEM_STATUSES.find((entry) => entry === value) ?? 'planned'
}

const CHAT_KINDS: readonly BotItemChatKind[] = ['home', 'chat', 'thread', 'automation']

function sourceOf(value: unknown): BotItemSource {
  const fields = record(value)
  const kind = CHAT_KINDS.find((entry) => entry === fields?.kind) ?? 'chat'
  return { kind, title: str(fields?.title) }
}

function madeByOf(value: unknown): BotItemMadeBy | null {
  const fields = record(value)
  const botId = str(fields?.botId)
  const chatId = str(fields?.chatId)
  return botId && chatId ? { botId, chatId } : null
}

function actorOf(value: unknown): BotItemActor {
  const fields = record(value)
  if (fields?.kind === 'bot') {
    return { kind: 'bot', botId: str(fields.botId) ?? '', chatId: str(fields.chatId) ?? '' }
  }
  if (fields?.kind === 'owner') {
    const device = str(fields.device)
    const person = record(fields.person)
    const accountId = str(person?.accountId)
    const name = str(person?.name)
    return {
      kind: 'owner',
      ...(device ? { device } : {}),
      ...(accountId && name ? { person: { accountId, name } } : {})
    }
  }
  return { kind: 'orca', why: str(fields?.why) ?? 'orca' }
}

function accountsOf(value: unknown): readonly string[] | null {
  if (!Array.isArray(value)) {
    return null
  }
  const accounts = value.filter((entry): entry is string => typeof entry === 'string' && !!entry)
  // A row naming no account is no one's, never the owner's.
  return accounts
}

export function itemRecordOf(row: SqliteRow): BotItemRecord {
  return {
    uid: text(row, 'uid'),
    number: integer(row, 'number'),
    ownerBotId: text(row, 'owner_bot_id'),
    assigneeKind: row.assignee_kind === 'owner' ? 'owner' : null,
    reassignEvent: optionalInteger(row, 'reassign_event'),
    chatId: text(row, 'chat_id'),
    source: sourceOf(json(row, 'source')),
    madeBy: madeByOf(json(row, 'made_by')),
    actsForAccounts: accountsOf(json(row, 'acts_for_accounts')),
    title: text(row, 'title'),
    description: optionalText(row, 'description'),
    doneMeans: optionalText(row, 'done_means'),
    status: statusOf(row.status),
    questionEvent: optionalInteger(row, 'question_event'),
    waitEvent: optionalInteger(row, 'wait_event'),
    closeNote: optionalText(row, 'close_note'),
    snoozedUntil: optionalInteger(row, 'snoozed_until'),
    version: integer(row, 'version'),
    lastEventId: integer(row, 'last_event_id'),
    lastActivityAt: integer(row, 'last_activity_at'),
    createdAt: integer(row, 'created_at'),
    updatedAt: integer(row, 'updated_at'),
    closedAt: optionalInteger(row, 'closed_at')
  }
}

export function linkRecordOf(row: SqliteRow): BotItemLinkRecord | null {
  const kind = BOT_ITEM_LINK_KINDS.find((entry) => entry === row.kind)
  if (!kind) {
    return null
  }
  return {
    itemUid: text(row, 'item_uid'),
    kind,
    ref: text(row, 'ref'),
    addedEvent: integer(row, 'added_event')
  }
}

export function eventRecordOf(row: SqliteRow): BotItemEventRecord {
  return {
    id: integer(row, 'id'),
    itemUid: text(row, 'item_uid'),
    kind: text(row, 'kind'),
    actor: actorOf(json(row, 'actor')),
    data: record(json(row, 'data')) ?? {},
    createdAt: integer(row, 'created_at')
  }
}

const ORIGIN_KINDS: readonly BotItemOrigin['kind'][] = [
  'owner',
  'person',
  'group',
  'automation',
  'bot'
]

/** How a request started, as an item's origin and a bot request's record keep it; null unreadable. */
export function requestStartOf(value: unknown): Omit<BotItemOrigin, 'rootKey'> | null {
  const start = record(value)
  const kind = ORIGIN_KINDS.find((entry) => entry === start?.kind)
  if (!start || !kind) {
    return null
  }
  return {
    kind,
    at: typeof start.at === 'number' && Number.isFinite(start.at) ? start.at : null,
    request: str(start.request) || null
  }
}

/** A `made` event's origin; null when it has none (an item made before Orca recorded it). */
export function originOf(value: unknown): BotItemOrigin | null {
  const rootKey = str(record(value)?.rootKey)
  const start = requestStartOf(value)
  return rootKey && start ? { rootKey, ...start } : null
}

/** An event as clients read it. */
export function eventViewOf(event: BotItemEventRecord): BotItemEvent {
  return {
    id: botItemEventId(event.id),
    kind: BOT_ITEM_EVENT_KINDS.find((kind) => kind === event.kind) ?? 'edited',
    actor: event.actor,
    data: event.data,
    at: event.createdAt
  }
}

export function relativeFileLinkResolutions(links: readonly BotItemLinkRecord[], folder: string) {
  return links
    .filter((l) => l.kind === 'file' && !/^(?:[a-zA-Z]:[\\/]|[/\\]|~(?:[\\/]|$))/.test(l.ref))
    .map((l) => ({ oldRef: l.ref, nextRef: resolve(folder, l.ref), addedEvent: l.addedEvent }))
}

export function reassignEventData(
  item: BotItemRecord,
  target: BotItemReassignTarget,
  fromBotName?: string | null,
  note?: string
): Record<string, unknown> {
  const from =
    item.assigneeKind === 'owner'
      ? { kind: 'owner' }
      : { kind: 'bot', botId: item.ownerBotId, name: fromBotName ?? null }
  const to =
    target.kind === 'owner'
      ? { kind: 'owner' }
      : { kind: 'bot', botId: target.botId, name: target.name }
  return note ? { from, to, note } : { from, to }
}
