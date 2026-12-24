import type SyncDatabase from '../sqlite/sync-database'
import { BotItemError } from './bot-item-error'
import { assertBotItemVersion } from './bot-items-edits'
import { assertBotItemText } from './bot-items-input'
import type { BotItemRecord, BotItemSource } from './bot-items-schema'

export type BotItemOwnerAddInput = {
  ownerBotId: string
  chatId: string
  source: BotItemSource
  actsForAccounts?: readonly string[] | null
  title: string
  description?: string
  doneMeans?: string
  status: 'planned' | 'working'
  mail: boolean
  requestId?: string
}

export type BotItemOwnerEditInput = {
  expectedVersion?: number
  title?: string
  description?: string
  doneMeans?: string
}

export type BotItemEditableField = 'title' | 'description' | 'doneMeans'
export type BotItemFieldDiff = Partial<
  Record<BotItemEditableField, { from: string | null; to: string | null }>
>

export function findOwnerAddedItemByRequest(
  db: SyncDatabase,
  ownerBotId: string,
  requestId: string
): { uid: string; eventId: number } | null {
  const row: unknown = db
    .prepare(
      `SELECT e.item_uid AS uid, e.id AS eventId
         FROM item_events e
         JOIN items i ON i.uid = e.item_uid
        WHERE i.owner_bot_id = ?
          AND e.kind = 'made'
          AND json_extract(e.actor, '$.kind') = 'owner'
          AND json_extract(e.data, '$.requestId') = ?
        LIMIT 1`
    )
    .get(ownerBotId, requestId)
  return typeof row === 'object' &&
    row !== null &&
    'uid' in row &&
    typeof row.uid === 'string' &&
    'eventId' in row &&
    typeof row.eventId === 'number'
    ? { uid: row.uid, eventId: row.eventId }
    : null
}

export function assertOwnerEditInput(changes: BotItemOwnerEditInput): void {
  assertBotItemText('title', changes.title)
  assertBotItemText('description', changes.description)
  assertBotItemText('doneMeans', changes.doneMeans)
  if (changes.title !== undefined && !changes.title.trim()) {
    throw new BotItemError('invalid_argument', 'An item needs a title.')
  }
}

export function computeOwnerEditDiff(
  item: BotItemRecord,
  changes: BotItemOwnerEditInput
): BotItemFieldDiff {
  assertBotItemVersion(item, changes.expectedVersion)
  const fields: BotItemFieldDiff = {}
  for (const field of ['title', 'description', 'doneMeans'] as const) {
    const value = changes[field]
    const to = value === undefined ? undefined : value === '' && field !== 'title' ? null : value
    if (to !== undefined && to !== item[field]) {
      fields[field] = { from: item[field], to }
    }
  }
  return fields
}
