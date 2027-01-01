// Bulk item-view query: rows, links, Needs you questions, waits, unseen marks and waiting asks in one round trip.
import {
  botItemEventId,
  isOpenBotItemStatus,
  parseBotItemNumber,
  type BotItemStatus
} from '#shared/bots/items/bot-items'
import { botItemDescriptionSnippet } from '#shared/bots/items/bot-item-description-snippet'
import { botItemQuestionShape } from '#shared/bots/items/bot-item-ask'
import { botItemQuestionPairing } from '#shared/bots/items/bot-item-question-answers'
import type SyncDatabase from '../../sqlite/sync-database'
import { BOT_ITEM_EVENT_NOT_BY_VIEWER, BOT_ITEM_OWNER_VIEWER } from './bot-item-author'
import { BotItemError } from './bot-item-error'
import {
  hasKeptWaitingAsks,
  keepWaitingAsksQuietly,
  waitingAskOf,
  type PendingWaitingAsk
} from './bot-item-waiting-ask-keep'
import {
  itemColumns,
  eventRecordOf,
  eventViewOf,
  integer,
  itemRecordOf,
  linkRecordOf,
  optionalInteger,
  statusOf,
  text
} from './bot-items-rows'
import type { BotItemEventRecord, BotItemLinkRecord, BotItemRecord } from './bot-items-schema'
import type { BotItemsTables } from './bot-items-tables'

export type BotItemViewRows = {
  items: BotItemRecord[]
  links: Record<string, BotItemLinkRecord[]>
  questions: Record<string, BotItemEventRecord>
  /** Multi-question Needs you items where an earlier owner comment already answered at least one line. */
  partiallyAnsweredQuestions?: Record<string, boolean>
  /** Waiting items' status events, whose note says what each waits on. */
  waits: Record<string, BotItemEventRecord>
  /** Active PR watches (`bot_pr_watches` not paused) per item: what will wake the bot. */
  prWatches: Record<string, string[]>
  /** When Orca's check-back comment fired after each Waiting item's current wait event. */
  checkBacks: Record<string, { id: number; at: number }>
  othersLast: Record<string, number>
  waitingAsks: Record<string, string>
  /** Made here because Markdown in many long descriptions would stall the main thread. */
  descriptionSnippets?: Record<string, string>
}

export function botItemDescriptionSnippets(
  items: readonly BotItemRecord[]
): Record<string, string> {
  const descriptionSnippets: Record<string, string> = {}
  for (const item of items) {
    const snippet = item.description ? botItemDescriptionSnippet(item.description) : ''
    if (snippet) {
      descriptionSnippets[item.uid] = snippet
    }
  }
  return descriptionSnippets
}

export function readBotItemViewRows(
  db: SyncDatabase,
  uids: readonly string[],
  waitingAskOf: (item: BotItemRecord) => number | null,
  withWaitingAsks = false,
  viewer = BOT_ITEM_OWNER_VIEWER,
  currentSchema = false,
  includeLinks = true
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
  if (includeLinks) {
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
  }
  const questions: Record<string, BotItemEventRecord> = {}
  const waits: Record<string, BotItemEventRecord> = {}
  const questionIds = new Set(items.flatMap((item) => item.questionEvent ?? []))
  const waitIds = items.flatMap((item) => (item.status === 'waiting' ? (item.waitEvent ?? []) : []))
  const eventIds = [...questionIds, ...waitIds]
  if (eventIds.length > 0) {
    for (const row of db
      .prepare(
        `SELECT ${columns.event} FROM item_events WHERE id IN (SELECT value FROM json_each(?))`
      )
      .all(JSON.stringify(eventIds))) {
      const event = eventRecordOf(row)
      ;(questionIds.has(event.id) ? questions : waits)[event.itemUid] = event
    }
  }
  const partiallyAnsweredQuestions: Record<string, boolean> = {}
  const multiQuestionItems = items.flatMap((item) => {
    const question = item.status === 'needs_you' ? questions[item.uid] : undefined
    return question && botItemQuestionShape(question.data).decisions.length > 1
      ? [{ item, question }]
      : []
  })
  if (multiQuestionItems.length > 0) {
    const hasOwnerCommentAfter = db.prepare(
      `SELECT 1 FROM item_events
         WHERE item_uid = ? AND id > ? AND kind = 'commented'
           AND json_extract(actor, '$.kind') = 'owner'
         LIMIT 1`
    )
    const readAskEvents = db.prepare(
      `SELECT ${columns.event} FROM item_events WHERE item_uid = ?
         AND (id >= ? OR (kind = 'commented' AND json_extract(data, '$.ask') IS NOT NULL))
       ORDER BY id`
    )
    for (const { item, question } of multiQuestionItems) {
      if (!hasOwnerCommentAfter.get(item.uid, question.id)) {
        continue
      }
      const askEvents = readAskEvents
        .all(item.uid, question.id)
        .map((row) => eventViewOf(eventRecordOf(row)))
      const entry = botItemQuestionPairing(item, askEvents).questions.get(
        botItemEventId(question.id)
      )
      if (entry?.answers.some(Boolean)) {
        partiallyAnsweredQuestions[item.uid] = true
      }
    }
  }
  const prWatches: Record<string, string[]> = {}
  const hasPrWatchesTable = Boolean(
    db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'bot_pr_watches'").get()
  )
  if (hasPrWatchesTable) {
    for (const row of db
      .prepare(
        `SELECT item_uid AS uid, pr_subject AS pr FROM bot_pr_watches
          WHERE item_uid IN (SELECT value FROM json_each(?)) AND paused_reason IS NULL
          ORDER BY updated_at DESC, pr_subject`
      )
      .all(ids)) {
      const uid = text(row, 'uid')
      ;(prWatches[uid] ??= []).push(text(row, 'pr'))
    }
  }
  const checkBacks: Record<string, { id: number; at: number }> = {}
  const waitingUids = items
    .filter((item) => item.status === 'waiting' && item.waitEvent !== null)
    .map((item) => item.uid)
  if (waitingUids.length > 0) {
    for (const row of db
      .prepare(
        `SELECT e.item_uid AS uid, e.id AS event_id, e.created_at AS created_at
           FROM item_events e JOIN items i ON i.uid = e.item_uid
          WHERE e.item_uid IN (SELECT value FROM json_each(?))
            AND i.wait_event IS NOT NULL AND e.id > i.wait_event
            AND e.kind = 'commented'
            AND json_extract(e.actor, '$.kind') = 'orca'
            AND json_extract(e.actor, '$.why') = 'check_back'
          ORDER BY e.id`
      )
      .all(JSON.stringify(waitingUids))) {
      checkBacks[text(row, 'uid')] = {
        id: integer(row, 'event_id'),
        at: integer(row, 'created_at')
      }
    }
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
    partiallyAnsweredQuestions,
    waits,
    prWatches,
    checkBacks,
    othersLast,
    waitingAsks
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

/** The newest `limit` events before `beforeId` (0: newest of all), split so SQLite seeks `idx_item_events_item`. */
export function readBotItemEventsBefore(
  db: SyncDatabase,
  eventColumns: string,
  uid: string,
  beforeId: number,
  limit: number
): BotItemEventRecord[] {
  const sql = `SELECT ${eventColumns} FROM item_events WHERE item_uid = ?${beforeId === 0 ? '' : ' AND id < ?'} ORDER BY id DESC LIMIT ?`
  const rows =
    beforeId === 0 ? db.prepare(sql).all(uid, limit) : db.prepare(sql).all(uid, beforeId, limit)
  return rows.map(eventRecordOf).toReversed()
}

export type BotItemOwnerShowQuery = {
  ref: string
  botId?: string
  newest: boolean
  before: number
  after: number
  limit: number
  recentLimit: number
  viewer: string
  eventsOnly: boolean
}

export type BotItemOwnerShowRows = {
  record: BotItemRecord
  rows: BotItemViewRows | null
  events: BotItemEventRecord[]
  recent: BotItemEventRecord[]
}

/** One consistent read transaction for `bots.items.owner.show`. */
export function readOwnerShowRows(
  db: SyncDatabase,
  readOnly: boolean,
  tables: Pick<BotItemsTables, 'get' | 'byNumber' | 'events' | 'eventsBefore'>,
  viewRows: (
    uids: readonly string[],
    withWaitingAsks: boolean,
    viewer: string,
    includeLinks: boolean,
    includeDescriptionSnippets: boolean,
    waitingAsk: (item: BotItemRecord) => number | null
  ) => BotItemViewRows,
  query: BotItemOwnerShowQuery
): BotItemOwnerShowRows {
  const pending: PendingWaitingAsk[] = []
  const keeps = !readOnly && hasKeptWaitingAsks(db)
  let result: BotItemOwnerShowRows
  db.exec('BEGIN')
  try {
    const trimmed = query.ref.trim()
    const number = parseBotItemNumber(trimmed)
    const record = number === null ? tables.get(trimmed) : tables.byNumber(number)
    if (!record) {
      throw new BotItemError(
        'not_found',
        number !== null
          ? `No item ${number} on this computer. \`orca bot item list --all\` lists them.`
          : `Item ${trimmed} was never made: a request named it, but making it failed. If it is still wanted, add it with \`orca bot item add\`.`
      )
    }
    if (query.botId !== undefined && record.ownerBotId !== query.botId) {
      throw new BotItemError('not_found', `No item ${record.number}.`)
    }
    const events = query.newest
      ? tables.eventsBefore(record.uid, query.before, query.limit + 1)
      : tables.events(record.uid, query.after, query.limit + 1)
    const rows = query.eventsOnly
      ? null
      : viewRows([record.uid], true, query.viewer, true, false, (item) =>
          waitingAskOf(db, item.uid, keeps, pending)
        )
    const recent = query.eventsOnly
      ? []
      : query.newest && query.before === 0 && query.limit + 1 >= query.recentLimit
        ? events.slice(-query.recentLimit)
        : tables.eventsBefore(record.uid, 0, query.recentLimit)
    result = { record, rows, events, recent }
  } finally {
    if (db.isTransaction) {
      db.exec('ROLLBACK')
    }
  }
  keepWaitingAsksQuietly(db, pending)
  return result
}
