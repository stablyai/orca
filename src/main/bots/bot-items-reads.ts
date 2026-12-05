// Item reads beyond one row: a bot's list with exact counts, links by what they point at, and the rows
// item views need in one round trip.
import type { BotItemActor, BotItemLinkKind, BotItemStatus } from '../../shared/bots/bot-items'
import {
  eventRecordOf,
  itemRecordOf,
  linkRecordOf,
  optionalInteger,
  statusOf,
  text
} from './bot-items-rows'
import type { BotRequestAsker } from '../../shared/bots/bot-acts-for'
import type { BotItemsNeedsYouSnapshot } from '../../shared/bots/bot-item-read-state'
import type { BotItemEventRecord, BotItemLinkRecord, BotItemRecord } from './bot-items-schema'
import { BotItemsTables } from './bot-items-tables'
import { BOT_ITEM_EVENT_NOT_BY_VIEWER, BOT_ITEM_OWNER_VIEWER } from './bot-item-author'
import { readBotItemViewRows, type BotItemViewRows } from './bot-items-view-rows'
import {
  readActiveBotItemCleanupHolds,
  type BotItemsCleanupHoldsQuery,
  type BotItemsCleanupHoldsResult
} from './bot-items-cleanup-holds-read'

export type BotItemListQuery = {
  botId: string
  statuses: readonly BotItemStatus[]
  /** Only these chats' items, counts included. */
  chatIds?: readonly string[]
  /** Only these people's items (`botItemListScope`): those acting for any of these teammates'
   *  accounts, or null for the owner's; absent: everyone's. */
  actsForAccounts?: readonly string[] | null
  /** Only items linking this: `item list --link`. */
  link?: { kind: BotItemLinkKind; ref: string }
  /** Only these items; the counts stay the whole scope's. */
  uids?: readonly string[]
  limit: number
  /** The last row of the previous page. */
  cursor?: { at: number; number: number }
}

export type BotItemClose = { actor: BotItemActor; actsFor: readonly BotRequestAsker[] | null }

/** The list's people part: the owner's own (null), any of these teammates', or everyone's (absent). */
function peopleScope(query: Pick<BotItemListQuery, 'actsForAccounts'>): {
  sql: string
  args: string[]
} {
  const accounts = query.actsForAccounts
  if (accounts === undefined) {
    return { sql: '', args: [] }
  }
  return accounts === null
    ? { sql: ' AND items.acts_for_accounts IS NULL', args: [] }
    : {
        sql: ' AND EXISTS (SELECT 1 FROM json_each(items.acts_for_accounts) WHERE value IN (SELECT value FROM json_each(?)))',
        args: [JSON.stringify(accounts)]
      }
}

export class BotItemsReads extends BotItemsTables {
  /** Links of a kind to any of these refs, across items. */
  linksTo(kind: BotItemLinkKind, refs: readonly string[]): BotItemLinkRecord[] {
    if (refs.length === 0) {
      return []
    }
    return this.db
      .prepare(
        `SELECT * FROM item_links WHERE kind = ? AND ref IN (SELECT value FROM json_each(?))`
      )
      .all(kind, JSON.stringify(refs))
      .flatMap((row) => linkRecordOf(row) ?? [])
  }

  /** Active (open or owed-mail) item links matching the requested cleanup refs, plus active file links. */
  activeCleanupHolds(query: BotItemsCleanupHoldsQuery): BotItemsCleanupHoldsResult {
    return readActiveBotItemCleanupHolds(this.db, query)
  }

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

  /** An item and where its work started (its `made` event's `startedIn`), in one call: what a
   *  finished worker's report names. */
  reportFact(uid: string): { item: BotItemRecord; startedIn: string | null } | null {
    const item = this.get(uid)
    if (!item) {
      return null
    }
    const made = this.db
      .prepare(
        "SELECT json_extract(data, '$.startedIn') AS started_in FROM item_events WHERE item_uid = ? AND kind = 'made' ORDER BY id LIMIT 1"
      )
      .get(uid)
    const startedIn = made?.started_in
    return { item, startedIn: typeof startedIn === 'string' && startedIn ? startedIn : null }
  }

  /** Whom the item was added for, as its `made` event kept it; null when the add could not tell. */
  madeActsFor(uid: string): BotRequestAsker[] | null {
    const made = this.db
      .prepare(
        "SELECT json_extract(data, '$.actsFor') AS acts_for FROM item_events WHERE item_uid = ? AND kind = 'made' ORDER BY id LIMIT 1"
      )
      .get(uid)
    const actsFor: unknown = typeof made?.acts_for === 'string' ? JSON.parse(made.acts_for) : null
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the host writes actsFor, from a turn's askers.
    return Array.isArray(actsFor) ? (actsFor as BotRequestAsker[]) : null
  }

  /** Every Dispatch any item links. */
  linkedDispatchRefs(): string[] {
    return this.db
      .prepare(`SELECT DISTINCT ref FROM item_links WHERE kind = 'dispatch'`)
      .all()
      .map((row) => String(row.ref))
  }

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

  /** The bot's own items, newest change first, with exact counts per status. */
  list(query: BotItemListQuery): {
    items: BotItemRecord[]
    counts: Partial<Record<BotItemStatus, number>>
  } {
    const chat = query.chatIds ? ' AND chat_id IN (SELECT value FROM json_each(?))' : ''
    const link = query.link
      ? ' AND uid IN (SELECT item_uid FROM item_links WHERE kind = ? AND ref = ?)'
      : ''
    const person = peopleScope(query)
    const scope = `owner_bot_id = ?${chat}${person.sql}${link}`
    const scopeArgs = [
      query.botId,
      ...(query.chatIds ? [JSON.stringify(query.chatIds)] : []),
      ...person.args,
      ...(query.link ? [query.link.kind, query.link.ref] : [])
    ]
    const counts: Partial<Record<BotItemStatus, number>> = {}
    for (const row of this.db
      .prepare(`SELECT status, COUNT(*) AS count FROM items WHERE ${scope} GROUP BY status`)
      .all(...scopeArgs)) {
      counts[statusOf(row.status)] = Number(row.count ?? 0)
    }
    // Named items are looked up by uid (CROSS JOIN keeps that order), not found in the bot's scan.
    const from = query.uids
      ? 'json_each(?) AS named CROSS JOIN items WHERE items.uid = named.value AND'
      : 'items WHERE'
    const cursor = query.cursor
      ? ' AND (last_activity_at < ? OR (last_activity_at = ? AND number < ?))'
      : ''
    const items = this.db
      .prepare(
        `SELECT items.* FROM ${from} ${scope}
           AND status IN (SELECT value FROM json_each(?))${cursor}
         ORDER BY last_activity_at DESC, number DESC LIMIT ?`
      )
      .all(
        ...(query.uids ? [JSON.stringify(query.uids)] : []),
        ...scopeArgs,
        JSON.stringify(query.statuses),
        ...(query.cursor ? [query.cursor.at, query.cursor.at, query.cursor.number] : []),
        query.limit
      )
      .map(itemRecordOf)
    return { items, counts }
  }

  /** Needs you items' bot, last activity, snooze and newest non-owner event in `people`'s scope
   *  (`botItemListScope`); cutoffs skip stale rows via covering indexes. */
  needsYou(
    people: Pick<BotItemListQuery, 'actsForAccounts'> = {},
    cutoffs?: readonly { botId: string; minActivityAt: number | null }[]
  ): {
    botId: string
    lastActivityAt: number
    snoozedUntil: number | null
    othersLastEventId: number
  }[] {
    const person = peopleScope(people)
    const cols =
      'SELECT owner_bot_id, last_activity_at, snoozed_until, others_last_event_id FROM items'
    const raw = !cutoffs
      ? this.db.prepare(`${cols} WHERE status = 'needs_you'${person.sql}`).all(...person.args)
      : cutoffs.flatMap(({ botId, minActivityAt }) =>
          minActivityAt === null
            ? this.db
                .prepare(`${cols} WHERE status = 'needs_you' AND owner_bot_id = ?${person.sql}`)
                .all(botId, ...person.args)
            : this.db
                .prepare(
                  `${cols} WHERE status = 'needs_you' AND owner_bot_id = ? AND last_activity_at > ?${person.sql}
                   UNION ALL
                   ${cols} WHERE status = 'needs_you' AND owner_bot_id = ? AND snoozed_until IS NOT NULL
                     AND snoozed_until > ? AND last_activity_at <= ?${person.sql}`
                )
                .all(
                  botId,
                  minActivityAt,
                  ...person.args,
                  botId,
                  minActivityAt,
                  minActivityAt,
                  ...person.args
                )
        )
    return raw.map((row) => ({
      botId: String(row.owner_bot_id),
      lastActivityAt: Number(row.last_activity_at),
      snoozedUntil: optionalInteger(row, 'snoozed_until'),
      othersLastEventId: Number(row.others_last_event_id)
    }))
  }

  /** One bot's Needs you items (snoozed and stale included) and the newest event on this host, read in one
   *  transaction: a bot's read cursor moves against both. The rows come from the Needs you index's range for
   *  the bot; the newest event is one seek on the events' key, whose ids only grow. A teammate's (`viewer`, their
   *  account) are their own items, as their list and count scope them, each with the newest event they didn't
   *  make, as their list shows it: one seek per item, newest first, on the item's events. */
  needsYouSnapshot(
    botId: string,
    viewer: string = BOT_ITEM_OWNER_VIEWER
  ): BotItemsNeedsYouSnapshot {
    const rowsOf = () =>
      viewer === BOT_ITEM_OWNER_VIEWER
        ? this.db
            .prepare(
              `SELECT uid, last_activity_at, snoozed_until, others_last_event_id FROM items
                 WHERE owner_bot_id = ? AND status = 'needs_you'`
            )
            .all(botId)
        : this.db
            .prepare(
              `SELECT uid, last_activity_at, snoozed_until,
                   IFNULL((SELECT id FROM item_events WHERE item_uid = items.uid
                     AND ${BOT_ITEM_EVENT_NOT_BY_VIEWER} ORDER BY id DESC LIMIT 1), 0) AS others_last_event_id
                 FROM items WHERE owner_bot_id = ? AND status = 'needs_you'${peopleScope({ actsForAccounts: [viewer] }).sql}`
            )
            .all(viewer, botId, JSON.stringify([viewer]))
    const read = (): BotItemsNeedsYouSnapshot => ({
      rows: rowsOf().map((row) => ({
        uid: text(row, 'uid'),
        lastActivityAt: Number(row.last_activity_at),
        snoozedUntil: optionalInteger(row, 'snoozed_until'),
        othersLastEventId: Number(row.others_last_event_id)
      })),
      // A bare MAX on the key is one seek; wrapped in another expression SQLite may scan the table.
      latest: Number(
        this.db.prepare('SELECT MAX(id) AS latest FROM item_events').get()?.latest ?? 0
      )
    })
    if (this.db.isTransaction) {
      return read()
    }
    this.db.exec('BEGIN')
    try {
      return read()
    } finally {
      // Read only: nothing to commit, and a failed read's error is not masked by a transaction SQLite already
      // ended.
      if (this.db.isTransaction) {
        this.db.exec('ROLLBACK')
      }
    }
  }

  /** The close each item's `closedAt` names: who made it, and whom its chat acted for when it says.
   *  Seeks each by item and time on the status-event index, so later events never grow the read. */
  closes(items: readonly { uid: string; closedAt: number }[]): Record<string, BotItemClose> {
    const closes: Record<string, BotItemClose> = {}
    for (const row of this.db
      .prepare(
        `SELECT * FROM item_events WHERE id IN (SELECT (SELECT id FROM item_events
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
    viewer = BOT_ITEM_OWNER_VIEWER
  ): BotItemViewRows {
    return readBotItemViewRows(
      this.db,
      uids,
      (item) => this.waitingAsk(item),
      withWaitingAsks,
      viewer
    )
  }

  showRows(
    uid: string,
    afterId: number,
    limit: number
  ): {
    rows: ReturnType<BotItemsReads['viewRows']>
    events: BotItemEventRecord[]
  } {
    // A version must describe the history the caller could have read.
    this.db.exec('BEGIN')
    try {
      return { rows: this.viewRows([uid]), events: this.events(uid, afterId, limit) }
    } finally {
      this.db.exec('ROLLBACK')
    }
  }
}
