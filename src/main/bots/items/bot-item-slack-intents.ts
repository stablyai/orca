// Host-owned SQLite queue of pending Slack card intents, updated atomically inside every item
// transaction and reconciled across downgraded-build writes on recovery.
import { botItemQuestionShape } from '#shared/bots/items/bot-item-ask'
import type { ConnectorItemAskTerminalReason } from '#shared/connectors/connector-item-ask-contract'
import type { SqliteRow } from '../../sqlite/sqlite-statement'
import type SyncDatabase from '../../sqlite/sync-database'
import { pairWaitingAsk } from './bot-item-waiting-ask-keep'
import { eventRecordOf, integer, itemRecordOf, optionalText, text } from './bot-items-rows'
import type { BotItemEventRecord, BotItemRecord } from './bot-items-schema'
import {
  isCardSource,
  parseBotItemSlackOrigin,
  type BotItemSlackIntentRecord,
  type BotItemSlackOrigin
} from './bot-item-slack-origin'

type Reason = ConnectorItemAskTerminalReason
const REASONS = new Set<string>(['answered', 'continue_in_orca', 'done', 'canceled', 'moved_on'])
const DDL = `CREATE TABLE IF NOT EXISTS item_slack_intents (
  item_uid TEXT NOT NULL, cycle INTEGER NOT NULL, account_id TEXT NOT NULL, host_id TEXT NOT NULL,
  bot_id TEXT NOT NULL, root_chat_id TEXT NOT NULL, source TEXT NOT NULL, external_id TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('open', 'terminal')), desired_event INTEGER NOT NULL, revision INTEGER NOT NULL,
  terminal_reason TEXT CHECK(terminal_reason IS NULL OR terminal_reason IN ('answered', 'continue_in_orca', 'done', 'canceled', 'moved_on')),
  acked_revision INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL, PRIMARY KEY (item_uid, cycle)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS idx_item_slack_intents_dirty ON item_slack_intents(item_uid, cycle) WHERE item_uid != '' AND revision > acked_revision;
CREATE INDEX IF NOT EXISTS idx_item_slack_intents_open ON item_slack_intents(item_uid, cycle) WHERE item_uid != '' AND state = 'open';`
const COLS =
  '(item_uid, cycle, account_id, host_id, bot_id, root_chat_id, source, external_id, state, desired_event, revision, terminal_reason, acked_revision, updated_at)'
const CP_UPSERT = `INSERT INTO item_slack_intents ${COLS} VALUES ('', 0, '', '', '', '', 'slack', '', 'terminal', ?, 0, NULL, 0, ?) ON CONFLICT(item_uid, cycle) DO UPDATE SET desired_event = MAX(item_slack_intents.desired_event, excluded.desired_event), updated_at = excluded.updated_at`

/** Non-floor-raising table creation for current schema only; initializes checkpoint to current tip. */
export function ensureItemSlackIntentsTable(db: SyncDatabase, now = Date.now()): void {
  db.exec(DDL)
  if (
    !db.prepare("SELECT 1 FROM pragma_table_info('item_slack_intents') WHERE name = 'card'").get()
  ) {
    db.exec('ALTER TABLE item_slack_intents ADD COLUMN card TEXT')
  }
  if (!db.prepare("SELECT 1 FROM item_slack_intents WHERE item_uid = '' AND cycle = 0").get()) {
    const tip = Number(
      db.prepare('SELECT COALESCE(MAX(id), 0) AS tip FROM item_events').get()?.tip ?? 0
    )
    db.prepare(CP_UPSERT).run(tip, now)
  }
}

export const hasItemSlackIntentsTable = (db: SyncDatabase): boolean =>
  Boolean(
    db
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'item_slack_intents'")
      .get()
  )

export function intentRecordOf(row: SqliteRow): BotItemSlackIntentRecord {
  const raw = optionalText(row, 'terminal_reason')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: checked against REASONS.
  const terminalReason = raw && REASONS.has(raw) ? (raw as Reason) : null
  return {
    itemUid: text(row, 'item_uid'),
    cycle: integer(row, 'cycle'),
    accountId: text(row, 'account_id'),
    hostId: text(row, 'host_id'),
    botId: text(row, 'bot_id'),
    rootChatId: text(row, 'root_chat_id'),
    source: isCardSource(row.source) ? row.source : 'slack',
    externalId: text(row, 'external_id'),
    state: row.state === 'open' ? 'open' : 'terminal',
    desiredEvent: integer(row, 'desired_event'),
    revision: integer(row, 'revision'),
    terminalReason,
    ackedRevision: integer(row, 'acked_revision'),
    updatedAt: integer(row, 'updated_at'),
    card: optionalText(row, 'card') ?? undefined
  }
}

export function readItemSlackOrigin(db: SyncDatabase, uid: string): BotItemSlackOrigin | null {
  const sql =
    "SELECT json_extract(data, '$.slackOrigin') AS o FROM item_events WHERE item_uid = ? AND kind = 'made' ORDER BY id LIMIT 1"
  const raw = optionalText(db.prepare(sql).get(uid) ?? {}, 'o')
  try {
    return raw ? parseBotItemSlackOrigin(JSON.parse(raw)) : null
  } catch {
    return null
  }
}

export const readSlackIntentCheckpoint = (db: SyncDatabase): number =>
  integer(db.prepare(SQL.cpRead).get() ?? {}, 'desired_event')

function upsertOpen(
  db: SyncDatabase,
  uid: string,
  o: BotItemSlackOrigin,
  desired: number,
  now: number
): void {
  const open = db.prepare(SQL.openOne).get(uid)
  if (open) {
    if (integer(open, 'desired_event') !== desired) {
      db.prepare(SQL.updOpen).run(desired, now, uid, integer(open, 'cycle'))
    }
    return
  }
  if (!db.prepare(SQL.hasCycle).get(uid, desired)) {
    db.prepare(
      `INSERT INTO item_slack_intents ${COLS} VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, 1, NULL, 0, ?)`
    ).run(
      uid,
      desired,
      o.accountId,
      o.hostId,
      o.botId,
      o.rootChatId,
      o.source,
      o.externalId,
      desired,
      now
    )
  }
}

function retireOpen(
  db: SyncDatabase,
  uid: string,
  reason: Reason,
  /** What closed it; null keeps naming the question. */
  eventId: number | null,
  now: number
): boolean {
  const sql =
    "UPDATE item_slack_intents SET state = 'terminal', desired_event = COALESCE(?, desired_event), terminal_reason = ?, revision = revision + 1, updated_at = ? WHERE item_uid = ? AND state = 'open'"
  return Number(db.prepare(sql).run(eventId, reason, now, uid).changes) > 0
}

const GOES_ON = new Set<unknown>(['working', 'waiting', 'done'])

/** Typed in the chat, an answer shows only by the assistant going back to work. */
const answeredInChat = ({ actor, data }: BotItemEventRecord): boolean =>
  actor.kind === 'bot' && GOES_ON.has(data.to)

const terminalReason = (
  db: SyncDatabase,
  uid: string,
  to: unknown,
  cause: unknown,
  upToId: number
): Reason =>
  to === 'done' || to === 'canceled'
    ? to
    : to === 'working' && cause === 'answer'
      ? pairWaitingAsk(db, uid, upToId).ask !== null
        ? 'continue_in_orca'
        : 'answered'
      : 'moved_on'

const isEligibleQuestion = (e: BotItemEventRecord, o: BotItemSlackOrigin): boolean =>
  e.kind === 'commented' &&
  e.actor.kind === 'bot' &&
  e.actor.botId === o.botId &&
  e.actor.chatId === o.rootChatId &&
  e.data.suppressSlackOriginCard !== true &&
  (botItemQuestionShape(e.data).decisions.length > 0 ||
    (typeof e.data.text === 'string' && e.data.text.trim().length > 0))

function applyItemAction(
  db: SyncDatabase,
  events: readonly BotItemEventRecord[],
  now: number
): void {
  const uid = events[0]!.itemUid
  if (events.some((e) => e.kind === 'reassigned')) {
    retireOpen(db, uid, 'moved_on', events.at(-1)!.id, now)
  }
  const st = events.findLast((e) => e.kind === 'status')
  if (!st) {
    return
  }
  if (answeredInChat(st)) {
    retireOpen(db, uid, 'answered', null, now)
    return
  }
  if (st.data.to !== 'needs_you') {
    if (db.prepare(SQL.hasOpen).get(uid)) {
      retireOpen(db, uid, terminalReason(db, uid, st.data.to, st.data.cause, st.id), st.id, now)
    }
    return
  }
  if (st.actor.kind !== 'bot') {
    return
  }
  const comment = events.findLast((e) => e.kind === 'commented' && e.actor.kind === 'bot')
  const itemRow = db.prepare(SQL.itemOwner).get(uid)
  const o = itemRow && itemRow.assignee_kind !== 'owner' ? readItemSlackOrigin(db, uid) : null
  const ok =
    o &&
    itemRow?.owner_bot_id === o.botId &&
    itemRow.chat_id === o.rootChatId &&
    st.actor.botId === o.botId &&
    st.actor.chatId === o.rootChatId
  if (!comment || !o || !ok || !isEligibleQuestion(comment, o)) {
    retireOpen(db, uid, 'moved_on', st.id, now)
    return
  }
  let desired = comment.id
  if (botItemQuestionShape(comment.data).decisions.length === 0) {
    const waiting = pairWaitingAsk(db, uid, Math.max(st.id, comment.id)).ask
    if (waiting !== null && waiting !== comment.id) {
      const row = db.prepare(SQL.eventById).get(waiting)
      if (!row || !isEligibleQuestion(eventRecordOf(row), o)) {
        retireOpen(db, uid, 'moved_on', st.id, now)
        return
      }
      desired = waiting
    }
  }
  upsertOpen(db, uid, o, desired, now)
}

function applyEventRows(
  db: SyncDatabase,
  rows: readonly SqliteRow[],
  advanceCp: boolean,
  now?: number
): void {
  const groups = new Map<string, BotItemEventRecord[]>()
  let tip = 0
  let lastAt = now ?? Date.now()
  for (const row of rows) {
    const event = eventRecordOf(row)
    tip = Math.max(tip, event.id)
    lastAt = now ?? event.createdAt
    const key = `${integer(row, 'action') || event.id}:${event.itemUid}`
    const list = groups.get(key) ?? []
    list.push(event)
    groups.set(key, list)
  }
  for (const events of groups.values()) {
    applyItemAction(db, events, lastAt)
  }
  if (advanceCp && tip > 0) {
    db.prepare(CP_UPSERT).run(tip, lastAt)
  }
}

export function syncSlackIntentsForAction(db: SyncDatabase, actionId: number, now?: number): void {
  const rows = db.prepare(SQL.action).all(actionId, actionId)
  if (rows.length > 0) {
    const gap = db.prepare(SQL.gap).all(readSlackIntentCheckpoint(db), actionId)
    applyEventRows(db, gap.length > 0 ? [...gap, ...rows] : rows, true, now)
  }
}

const SQL = {
  cpRead: "SELECT desired_event FROM item_slack_intents WHERE item_uid = '' AND cycle = 0",
  openOne:
    "SELECT cycle, desired_event FROM item_slack_intents WHERE item_uid = ? AND state = 'open' ORDER BY cycle DESC LIMIT 1",
  updOpen:
    "UPDATE item_slack_intents SET desired_event = ?, revision = revision + 1, updated_at = ? WHERE item_uid = ? AND cycle = ? AND state = 'open'",
  hasCycle: 'SELECT 1 FROM item_slack_intents WHERE item_uid = ? AND cycle = ?',
  itemOwner: 'SELECT owner_bot_id, chat_id, assignee_kind FROM items WHERE uid = ?',
  eventById: 'SELECT id, item_uid, kind, actor, data, created_at FROM item_events WHERE id = ?',
  action:
    'SELECT id, item_uid, kind, actor, data, action, created_at FROM item_events WHERE id >= ? AND action = ? ORDER BY id ASC',
  gap: 'SELECT id, item_uid, kind, actor, data, action, created_at FROM item_events WHERE id > ? AND id < ? ORDER BY id ASC',
  hasOpen: "SELECT 1 FROM item_slack_intents WHERE item_uid = ? AND state = 'open' LIMIT 1",
  retireBot:
    "UPDATE item_slack_intents SET state = 'terminal', desired_event = 0, terminal_reason = ?, revision = revision + 1, updated_at = ? WHERE state = 'open' AND item_uid != '' AND (bot_id = ? OR item_uid IN (SELECT uid FROM items WHERE owner_bot_id = ?))",
  openAll: "SELECT * FROM item_slack_intents WHERE item_uid != '' AND state = 'open'",
  dirty:
    "SELECT * FROM item_slack_intents WHERE item_uid != '' AND revision > acked_revision ORDER BY item_uid ASC, cycle ASC LIMIT ?",
  byItem:
    "SELECT * FROM item_slack_intents WHERE item_uid = ? AND item_uid != '' ORDER BY cycle ASC",
  ack: 'UPDATE item_slack_intents SET acked_revision = ? WHERE item_uid = ? AND cycle = ? AND revision = ? AND acked_revision < ?'
}

export const retireBotSlackIntents = (
  db: SyncDatabase,
  botId: string,
  reason: Reason = 'canceled',
  now = Date.now()
): number => Number(db.prepare(SQL.retireBot).run(reason, now, botId, botId).changes)

const staleReason = (item: BotItemRecord | null, i: BotItemSlackIntentRecord): Reason | null =>
  !item
    ? 'canceled'
    : item.status !== 'needs_you'
      ? item.status === 'done' || item.status === 'canceled'
        ? item.status
        : 'moved_on'
      : item.ownerBotId !== i.botId || item.chatId !== i.rootChatId || item.assigneeKind !== null
        ? 'moved_on'
        : null

export function reconcileSlackIntents(db: SyncDatabase, now = Date.now()) {
  const laterRows = db
    .prepare('SELECT * FROM item_events WHERE id > ? ORDER BY id ASC')
    .all(readSlackIntentCheckpoint(db))
  applyEventRows(db, laterRows, true, now)
  let retiredStale = 0
  for (const intent of db.prepare(SQL.openAll).all().map(intentRecordOf)) {
    const row = db.prepare('SELECT * FROM items WHERE uid = ?').get(intent.itemUid)
    const item = row ? itemRecordOf(row) : null
    const reason = staleReason(item, intent)
    if (reason && retireOpen(db, intent.itemUid, reason, item?.lastEventId ?? 0, now)) {
      retiredStale++
    }
  }
  return { reconciledEvents: laterRows.length, retiredStale }
}

export const readDirtySlackIntents = (db: SyncDatabase, limit = 100): BotItemSlackIntentRecord[] =>
  db.prepare(SQL.dirty).all(limit).map(intentRecordOf)

export const readItemSlackIntents = (db: SyncDatabase, uid: string): BotItemSlackIntentRecord[] =>
  db.prepare(SQL.byItem).all(uid).map(intentRecordOf)

export const ackSlackIntent = (db: SyncDatabase, uid: string, cycle: number, r: number): boolean =>
  Number(db.prepare(SQL.ack).run(r, uid, cycle, r, r).changes) > 0

export const setSlackIntentCard = (
  db: SyncDatabase,
  uid: string,
  cycle: number,
  card: string
): boolean =>
  Number(
    db
      .prepare('UPDATE item_slack_intents SET card = ? WHERE item_uid = ? AND cycle = ?')
      .run(card, uid, cycle).changes
  ) > 0
