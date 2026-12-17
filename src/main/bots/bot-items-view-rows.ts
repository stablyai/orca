// Bulk item-view query: rows, links, Needs you questions, waits, unseen marks and waiting asks in one round trip.
import {
  botItemEventId,
  isOpenBotItemStatus,
  type BotItemStatus
} from '../../shared/bots/bot-items'
import type SyncDatabase from '../sqlite/sync-database'
import { BOT_ITEM_EVENT_NOT_BY_VIEWER, BOT_ITEM_OWNER_VIEWER } from './bot-item-author'
import { BotItemError } from './bot-item-error'
import {
  itemColumns,
  eventRecordOf,
  integer,
  itemRecordOf,
  linkRecordOf,
  optionalInteger,
  statusOf,
  text
} from './bot-items-rows'
import type { BotItemEventRecord, BotItemLinkRecord, BotItemRecord } from './bot-items-schema'

export type BotItemViewRows = {
  items: BotItemRecord[]
  links: Record<string, BotItemLinkRecord[]>
  questions: Record<string, BotItemEventRecord>
  /** Waiting items' status events, whose note says what each waits on. */
  waits: Record<string, BotItemEventRecord>
  othersLast: Record<string, number>
  waitingAsks: Record<string, string>
  /** True when `waitingAsks` was computed, so absence means "no pending ask" rather than "not read". */
  waitingAsksComputed?: true
}

export function readBotItemViewRows(
  db: SyncDatabase,
  uids: readonly string[],
  waitingAskOf: (item: BotItemRecord) => number | null,
  withWaitingAsks = false,
  viewer = BOT_ITEM_OWNER_VIEWER,
  currentSchema = false
): BotItemViewRows {
  const columns = itemColumns(currentSchema)
  const ids = JSON.stringify(uids)
  const rows = db
    .prepare(`SELECT ${columns.item} FROM items WHERE uid IN (SELECT value FROM json_each(?))`)
    .all(ids)
  const items = rows.map(itemRecordOf)
  const othersLast: Record<string, number> = {}
  const teammates =
    viewer === BOT_ITEM_OWNER_VIEWER
      ? null
      : db
          .prepare(
            `SELECT item_uid AS uid, MAX(id) AS others_last_event_id FROM item_events
               WHERE item_uid IN (SELECT value FROM json_each(?)) AND ${BOT_ITEM_EVENT_NOT_BY_VIEWER}
               GROUP BY item_uid`
          )
          .all(ids, viewer)
  for (const row of teammates ?? rows) {
    const id = integer(row, 'others_last_event_id')
    if (id > 0) {
      othersLast[text(row, 'uid')] = id
    }
  }
  const links: Record<string, BotItemLinkRecord[]> = {}
  for (const row of db
    .prepare(
      `SELECT ${columns.link} FROM item_links WHERE item_uid IN (SELECT value FROM json_each(?))
        ORDER BY added_event, ref`
    )
    .all(ids)) {
    const record = linkRecordOf(row)
    if (record) {
      ;(links[record.itemUid] ??= []).push(record)
    }
  }
  const questions: Record<string, BotItemEventRecord> = {}
  const waits: Record<string, BotItemEventRecord> = {}
  const questionIds = new Set(items.flatMap((item) => item.questionEvent ?? []))
  const waitIds = items.flatMap((item) => (item.status === 'waiting' ? (item.waitEvent ?? []) : []))
  for (const row of db
    .prepare(
      `SELECT ${columns.event} FROM item_events WHERE id IN (SELECT value FROM json_each(?))`
    )
    .all(JSON.stringify([...questionIds, ...waitIds]))) {
    const event = eventRecordOf(row)
    ;(questionIds.has(event.id) ? questions : waits)[event.itemUid] = event
  }
  const waitingAsks: Record<string, string> = {}
  for (const item of withWaitingAsks ? items : []) {
    const ask = isOpenBotItemStatus(item.status) ? waitingAskOf(item) : null
    if (ask !== null) {
      waitingAsks[item.uid] = botItemEventId(ask)
    }
  }
  return {
    items,
    links,
    questions,
    waits,
    othersLast,
    waitingAsks,
    ...(withWaitingAsks ? { waitingAsksComputed: true as const } : {})
  }
}

export type BotItemOwnerStatusTarget = {
  uid: string
  number: number
  ownerBotId: string
  chatId: string
  title: string
  status: BotItemStatus
  questionEvent: number | null
}

/** Resolves owner-status targets in one worker call without reading descriptions or events, plus
 *  only `dispatch`/`automation` links when closing without comment. */
export function readOwnerStatusTargets(
  db: SyncDatabase,
  currentSchema: boolean,
  refs: readonly string[],
  includeWorkLinks = false
): { items: BotItemOwnerStatusTarget[]; workLinks: BotItemLinkRecord[] } {
  if (refs.length === 0) {
    return { items: [], workLinks: [] }
  }
  const cols = currentSchema
    ? 'uid, number, owner_bot_id, chat_id, title, status, question_event'
    : '*'
  const byUid = db.prepare(`SELECT ${cols} FROM items WHERE uid = ?`)
  const byNumber = db.prepare(`SELECT ${cols} FROM items WHERE number = ?`)
  const items: BotItemOwnerStatusTarget[] = []
  for (const ref of refs) {
    const trimmed = ref.trim()
    const numeric = /^\d+$/.test(trimmed)
    const row = numeric ? byNumber.get(Number(trimmed)) : byUid.get(trimmed)
    if (!row) {
      throw new BotItemError(
        'not_found',
        numeric
          ? `No item ${trimmed} on this computer. \`orca bot item list --all\` lists them.`
          : `Item ${trimmed} was never made: a request named it, but making it failed. If it is still wanted, add it with \`orca bot item add\`.`
      )
    }
    items.push({
      uid: text(row, 'uid'),
      number: integer(row, 'number'),
      ownerBotId: text(row, 'owner_bot_id'),
      chatId: text(row, 'chat_id'),
      title: text(row, 'title'),
      status: statusOf(row.status),
      questionEvent: optionalInteger(row, 'question_event')
    })
  }
  if (!includeWorkLinks) {
    return { items, workLinks: [] }
  }
  const uids = [...new Set(items.map((item) => item.uid))]
  const workLinks = db
    .prepare(
      `SELECT ${itemColumns(currentSchema).link} FROM item_links
        WHERE item_uid IN (SELECT value FROM json_each(?))
          AND kind IN ('dispatch', 'automation')
        ORDER BY added_event, ref`
    )
    .all(JSON.stringify(uids))
    .flatMap((row) => linkRecordOf(row) ?? [])
  return { items, workLinks }
}
