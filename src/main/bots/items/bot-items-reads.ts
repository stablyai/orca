// Item reads beyond one row: a bot's list with exact counts, links by what they point at, and the rows
// item views need in one round trip.
import type SyncDatabase from '../../sqlite/sync-database'
import type { BotItemShown } from '#shared/bots/items/bot-item-question-view'
import {
  botItemEventId,
  isOpenBotItemStatus,
  type BotItemActor,
  type BotItemLinkKind,
  type BotItemMetadata,
  type BotItemMetadataField,
  type BotItemStatus
} from '../../../shared/bots/items/bot-items'
import {
  eventRecordOf,
  integer,
  itemRecordOf,
  linkRecordOf,
  optionalInteger,
  optionalText,
  statusOf,
  text
} from './bot-items-rows'
import type { BotRequestAsker } from '../../../shared/bots/access/bot-acts-for'
import type { BotItemEventRecord, BotItemLinkRecord, BotItemRecord } from './bot-items-schema'
import type { BotItemsTables } from './bot-items-tables'
import { openQuestionsOf, waitingAskOf } from './bot-item-waiting-ask-keep'
import type { BotItemTransactions } from './bot-item-transactions'
import { BOT_ITEM_OWNER_VIEWER } from './bot-item-author'
import {
  botItemDescriptionSnippets,
  readBotItemViewRows,
  readOwnerShowRows,
  type BotItemOwnerShowQuery,
  type BotItemOwnerShowRows,
  type BotItemViewRows
} from './bot-items-view-rows'
import {
  readActiveBotItemCleanupHolds,
  type BotItemsCleanupHoldsQuery
} from './bot-items-cleanup-holds-read'
import { readNextWaitingCheckBackAt } from './bot-item-waiting-check-back-sql'
import { readChatsHoldingItems, readOpenChatBotItems } from './bot-items-open-chat-read'
import {
  type BotStoppedItemsQuery,
  type BotStoppedItemsScope,
  readChatsWithWork,
  readStoppedItems
} from './bot-items-stopped-read'
import { readItemSlackOrigin } from './bot-item-slack-intents'

import { peopleScope, readUrlsNaming, type BotItemListQuery } from './bot-items-list-read'

export { peopleScope, type BotItemListQuery }

export type BotItemClose = { actor: BotItemActor; actsFor: readonly BotRequestAsker[] | null }
export type { BotItemOwnerShowQuery, BotItemOwnerShowRows }

const METADATA_COLUMNS = {
  status: 'status',
  updatedAt: 'updated_at',
  version: 'version'
} as const satisfies Record<BotItemMetadataField, string>

export class BotItemsReads {
  constructor(
    private readonly db: SyncDatabase,
    private readonly readOnly: boolean,
    private readonly canMutateSchema: boolean,
    private readonly tables: BotItemsTables,
    private readonly transactions: Pick<BotItemTransactions, 'waitingAsk'>
  ) {}

  /** Links of a kind to any of these refs, across items. */
  linksTo(kind: BotItemLinkKind, refs: readonly string[]): BotItemLinkRecord[] {
    if (refs.length === 0) {
      return []
    }
    return this.db
      .prepare(
        `SELECT ${this.tables.columns.link} FROM item_links WHERE kind = ? AND ref IN (SELECT value FROM json_each(?))`
      )
      .all(kind, JSON.stringify(refs))
      .flatMap((row) => linkRecordOf(row) ?? [])
  }

  /** Active (open or owed-mail) item links matching the requested cleanup refs, plus active file links. */
  activeCleanupHolds = (query: BotItemsCleanupHoldsQuery) =>
    readActiveBotItemCleanupHolds(this.db, query)

  /** Earliest timestamp when any eligible unchecked Waiting item will be due, or null. */
  nextWaitingCheckBackAt = (activeBotIds: readonly string[], skipUids: readonly string[] = []) =>
    readNextWaitingCheckBackAt(this.db, this.readOnly, activeBotIds, skipUids)

  /** Distinct items linking any of these refs, by the ref index; `limit` bounds existence checks. */
  itemsLinking(kind: BotItemLinkKind, refs: readonly string[], limit?: number): string[] {
    if (refs.length === 0) {
      return []
    }
    const base = `SELECT DISTINCT item_uid FROM item_links WHERE kind = ? AND ref IN (SELECT value FROM json_each(?))`
    const rows =
      limit === undefined
        ? this.db.prepare(base).all(kind, JSON.stringify(refs))
        : this.db.prepare(`${base} LIMIT ?`).all(kind, JSON.stringify(refs), limit)
    return rows.map((row) => String(row.item_uid))
  }

  private madeField = (uid: string, path: '$.startedIn' | '$.actsFor'): unknown =>
    this.db
      .prepare(
        `SELECT json_extract(data, '${path}') AS v FROM item_events WHERE item_uid = ? AND kind = 'made' ORDER BY id LIMIT 1`
      )
      .get(uid)?.v

  /** An item and where its work started (its `made` event's `startedIn`), in one call: what a
   *  finished worker's report names. */
  reportFact(uid: string): { item: BotItemRecord; startedIn: string | null } | null {
    const item = this.tables.get(uid)
    if (!item) {
      return null
    }
    const startedIn = this.madeField(uid, '$.startedIn')
    return { item, startedIn: typeof startedIn === 'string' && startedIn ? startedIn : null }
  }

  /** Immutable Slack binding from the item's `made` event; null for legacy URL-only or non-Slack items. */
  itemSlackOrigin = (uid: string) => readItemSlackOrigin(this.db, uid)

  /** The title the item had at an event: what the first rename after it replaced (empty if that wasn't
   *  saved), else today's. */
  titleWhen(uid: string, eventId: number): string | null {
    const sql = `SELECT COALESCE((SELECT COALESCE(json_extract(data, '$.fields.title.from'), '')
      FROM item_events WHERE item_uid = i.uid AND id > ? AND kind = 'edited'
      AND json_type(data, '$.fields.title') IS NOT NULL ORDER BY id LIMIT 1), title) AS title
      FROM items i WHERE uid = ?`
    return optionalText(this.db.prepare(sql).get(eventId, uid) ?? {}, 'title')
  }

  /** Whom the item was added for, as its `made` event kept it; null when the add could not tell. */
  madeActsFor(uid: string): BotRequestAsker[] | null {
    const raw = this.madeField(uid, '$.actsFor')
    const actsFor: unknown = typeof raw === 'string' ? JSON.parse(raw) : null
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the host writes actsFor, from a turn's askers.
    return Array.isArray(actsFor) ? (actsFor as BotRequestAsker[]) : null
  }

  /** Every Dispatch any item links. */
  linkedDispatchRefs = (): string[] =>
    this.db
      .prepare(`SELECT DISTINCT ref FROM item_links WHERE kind = 'dispatch'`)
      .all()
      .map((row) => String(row.ref))

  /** In progress items that link at least one Dispatch: the only non-waiting items a usage-limit stop can move. */
  workingDispatchItemUids(): string[] {
    return this.db
      .prepare(
        `SELECT items.uid FROM items
         WHERE items.status = 'working'
           AND EXISTS (
             SELECT 1 FROM item_links
             WHERE item_links.item_uid = items.uid AND item_links.kind = 'dispatch'
           )`
      )
      .all()
      .map((row) => String(row.uid))
  }

  metadata(
    query: Pick<BotItemListQuery, 'botId' | 'actsForAccounts'> & {
      numbers: readonly BotItemMetadata['number'][]
      fields: readonly BotItemMetadataField[]
    }
  ): BotItemMetadata[] {
    const person = peopleScope(query)
    const columns = query.fields.map((field) => METADATA_COLUMNS[field]).join(', ')
    return this.db
      .prepare(
        `SELECT items.number, ${columns}
         FROM json_each(?) AS named CROSS JOIN items
         WHERE items.number = named.value AND items.owner_bot_id = ?${person.sql}
         ORDER BY named.key`
      )
      .all(JSON.stringify(query.numbers), query.botId, ...person.args)
      .map((row) => ({
        number: integer(row, 'number'),
        ...(row.status !== undefined ? { status: statusOf(row.status) } : {}),
        ...(row.updated_at !== undefined ? { updatedAt: integer(row, 'updated_at') } : {}),
        ...(row.version !== undefined ? { version: integer(row, 'version') } : {})
      }))
  }

  /** The bot's own items, newest change first, with exact counts per status. */
  list(query: BotItemListQuery): {
    items: BotItemRecord[]
    counts: Partial<Record<BotItemStatus, number>>
  } {
    const chat = !query.chatIds
      ? ''
      : query.viaHandoff
        ? " AND (chat_id IN (SELECT value FROM json_each(?)) OR (json_extract(source, '$.kind') = 'home' AND json_extract(made_by, '$.chatId') IN (SELECT value FROM json_each(?))))"
        : ' AND chat_id IN (SELECT value FROM json_each(?))'
    const urls = query.link ? readUrlsNaming(this.db, query.link) : []
    const link = query.link
      ? ` AND uid IN (SELECT item_uid FROM item_links WHERE (kind = ? AND ref IN (SELECT value FROM json_each(?)))${urls.length > 0 ? " OR (kind = 'url' AND ref IN (SELECT value FROM json_each(?)))" : ''})`
      : ''
    const person = peopleScope(query)
    const awake =
      query.awakeAt === undefined ? '' : ' AND (snoozed_until IS NULL OR snoozed_until <= ?)'
    const scope = `owner_bot_id = ?${chat}${person.sql}${link}${awake}`
    const chatJson = query.chatIds ? JSON.stringify(query.chatIds) : null
    const scopeArgs = [
      query.botId,
      ...(chatJson !== null ? (query.viaHandoff ? [chatJson, chatJson] : [chatJson]) : []),
      ...person.args,
      ...(query.link
        ? [query.link.kind, JSON.stringify([query.link.ref, ...(query.link.legacyPaths ?? [])])]
        : []),
      ...(urls.length > 0 ? [JSON.stringify(urls)] : []),
      ...(query.awakeAt === undefined ? [] : [query.awakeAt])
    ]
    const counts: Partial<Record<BotItemStatus, number>> = {}
    if (!query.skipCounts) {
      for (const row of this.db
        .prepare(`SELECT status, COUNT(*) AS count FROM items WHERE ${scope} GROUP BY status`)
        .all(...scopeArgs)) {
        counts[statusOf(row.status)] = Number(row.count ?? 0)
      }
    }
    // Named items are looked up by uid (CROSS JOIN keeps that order), not found in the bot's scan.
    const from = query.uids
      ? 'json_each(?) AS named CROSS JOIN items WHERE items.uid = named.value AND'
      : 'items WHERE'
    const single = query.statuses.length === 1 ? query.statuses[0] : undefined
    const literalStatus = single === 'planned' || single === 'needs_you' ? single : null
    const statusClause = literalStatus
      ? ` AND status = '${literalStatus}'`
      : single
        ? ' AND status = ?'
        : ' AND status IN (SELECT value FROM json_each(?))'
    const activity =
      query.activeAtMost !== undefined
        ? 'MAX(last_activity_at, COALESCE(snoozed_until, last_activity_at))'
        : 'last_activity_at'
    const activeAtMost = query.activeAtMost !== undefined ? ` AND ${activity} <= ?` : ''
    const asc = query.order === 'asc'
    const cmp = asc ? '>' : '<'
    const dir = asc ? 'ASC' : 'DESC'
    const baseWhere = `${from} ${scope}${statusClause}`
    const baseArgs = [
      ...(query.uids ? [JSON.stringify(query.uids)] : []),
      ...scopeArgs,
      ...(literalStatus ? [] : [single ?? JSON.stringify(query.statuses)])
    ]
    const activeAtMostArgs = query.activeAtMost !== undefined ? [query.activeAtMost] : []
    if (!query.cursor) {
      const items = this.db
        .prepare(
          `SELECT ${this.tables.columns.items} FROM ${baseWhere}${activeAtMost}
           ORDER BY ${activity} ${dir}, number ${dir} LIMIT ?`
        )
        .all(...baseArgs, ...activeAtMostArgs, query.limit)
        .map(itemRecordOf)
      return { items, counts }
    }
    // Split tied-timestamp and strictly-later rows so SQLite seeks all three index columns (owner, activity, number).
    const sameAt =
      query.activeAtMost === undefined || query.cursor.at <= query.activeAtMost
        ? this.db
            .prepare(
              `SELECT ${this.tables.columns.items} FROM ${baseWhere} AND ${activity} = ? AND number ${cmp} ?
               ORDER BY number ${dir} LIMIT ?`
            )
            .all(...baseArgs, query.cursor.at, query.cursor.number, query.limit)
        : []
    const remaining = query.limit - sameAt.length
    const afterAt =
      remaining > 0 &&
      (!asc || query.activeAtMost === undefined || query.cursor.at < query.activeAtMost)
        ? this.db
            .prepare(
              `SELECT ${this.tables.columns.items} FROM ${baseWhere} AND ${activity} ${cmp} ?${activeAtMost}
               ORDER BY ${activity} ${dir}, number ${dir} LIMIT ?`
            )
            .all(...baseArgs, query.cursor.at, ...activeAtMostArgs, remaining)
        : []
    return { items: [...sameAt, ...afterAt].map(itemRecordOf), counts }
  }

  /** Which of `chatIds` hold an open item of `botId`'s, and when each one's newest closed item closed. */
  chatsHoldingItems = (botId: string, chatIds: readonly string[]) =>
    readChatsHoldingItems(this.db, this.canMutateSchema, botId, chatIds)

  chatsWithWork = (scope: BotStoppedItemsScope) => readChatsWithWork(this.db, scope)

  stopped = (query: BotStoppedItemsQuery) =>
    readStoppedItems(this.db, this.tables.columns.items, query)

  /** Open items belonging to `botId` in `chatIds`, ordered newest first, with exact open total. */
  openInChats = (botId: string, chatIds: readonly string[], limit: number) =>
    readOpenChatBotItems(this.db, this.canMutateSchema, botId, chatIds, limit)

  /** What decides each of these items' Activity marks (status, snooze, last activity, newest event by anyone but
   *  the owner), by the owner-and-status index; an item not listed is deleted or another bot's. */
  markFacts(
    botId: string,
    uids: readonly string[]
  ): {
    uid: string
    status: BotItemStatus
    snoozedUntil: number | null
    lastActivityAt: number
    othersLastEventId: number
  }[] {
    if (uids.length === 0) {
      return []
    }
    return this.db
      .prepare(
        `SELECT uid, status, snoozed_until, last_activity_at, others_last_event_id FROM items
           WHERE owner_bot_id = ? AND uid IN (SELECT value FROM json_each(?))`
      )
      .all(botId, JSON.stringify(uids))
      .map((row) => ({
        uid: text(row, 'uid'),
        status: statusOf(row.status),
        snoozedUntil: optionalInteger(row, 'snoozed_until'),
        lastActivityAt: Number(row.last_activity_at),
        othersLastEventId: Number(row.others_last_event_id)
      }))
  }

  /** The close each item's `closedAt` names: who made it, and whom its chat acted for when it says.
   *  Seeks each by item and time on the status-event index, so later events never grow the read. */
  closes(items: readonly { uid: string; closedAt: number }[]): Record<string, BotItemClose> {
    const closes: Record<string, BotItemClose> = {}
    for (const row of this.db
      .prepare(
        `SELECT ${this.tables.columns.event} FROM item_events WHERE id IN (SELECT (SELECT id FROM item_events
           WHERE item_uid = json_extract(named.value, '$.uid') AND kind = 'status'
             AND created_at = json_extract(named.value, '$.closedAt')
             AND json_extract(data, '$.to') IN ('done', 'canceled')
           ORDER BY id DESC LIMIT 1) FROM json_each(?) AS named)`
      )
      .all(JSON.stringify(items))) {
      const event = eventRecordOf(row)
      const { actsFor } = event.data
      closes[event.itemUid] = {
        actor: event.actor,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the host writes actsFor, from a turn's askers.
        actsFor: Array.isArray(actsFor) ? (actsFor as BotRequestAsker[]) : null
      }
    }
    return closes
  }

  /** What item views need, for many items in one round trip: rows, links, Needs you questions, waits
   *  and the newest event anyone but the owner made. */
  viewRows(
    uids: readonly string[],
    /** Also each open item's waiting ask, which reads its events: for its own view only. */
    withWaitingAsks = false,
    /** Whose unseen marks `othersLast` holds: the owner's (kept on each row), or a teammate's. */
    viewer = BOT_ITEM_OWNER_VIEWER,
    includeLinks = true,
    includeDescriptionSnippets = false,
    waitingAsk: (item: BotItemRecord) => number | null = (item) =>
      this.transactions.waitingAsk(item)
  ): BotItemViewRows {
    const rows = readBotItemViewRows(
      this.db,
      uids,
      waitingAsk,
      withWaitingAsks,
      viewer,
      this.canMutateSchema,
      includeLinks
    )
    return includeDescriptionSnippets
      ? { ...rows, descriptionSnippets: botItemDescriptionSnippets(rows.items) }
      : rows
  }

  /** The newest event on this bot's items: what the owner has seen once its Items tab opens. */
  latestEventId = (botId: string): number =>
    Number(
      this.db
        .prepare('SELECT COALESCE(MAX(last_event_id), 0) AS id FROM items WHERE owner_bot_id = ?')
        .get(botId)?.id ?? 0
    )

  showRows(
    uid: string,
    afterId: number,
    limit: number
  ): {
    rows: ReturnType<BotItemsReads['viewRows']>
    events: BotItemEventRecord[]
    openAsk: BotItemShown['openAsk'] | null
  } {
    // A version must describe the history the caller could have read.
    this.db.exec('BEGIN')
    try {
      const rows = this.viewRows([uid])
      const item = rows.items.find(({ status }) => isOpenBotItemStatus(status))
      // Inside a read, so a waiting ask worked out here is used, not kept.
      const id = item ? waitingAskOf(this.db, uid, true, []) : null
      const openAsk =
        id === null || id === item?.questionEvent
          ? null
          : { eventId: botItemEventId(id), questions: openQuestionsOf(this.db, uid, id) }
      return { rows, events: this.tables.events(uid, afterId, limit), openAsk }
    } finally {
      if (this.db.isTransaction) {
        this.db.exec('ROLLBACK')
      }
    }
  }

  ownerShowRows = (query: BotItemOwnerShowQuery): BotItemOwnerShowRows =>
    readOwnerShowRows(
      this.db,
      this.readOnly,
      this.tables,
      (...args) => this.viewRows(...args),
      query
    )
}
