// Reads of one item: its row, links and events, and the checks of who may write it.
import type SyncDatabase from '../../sqlite/sync-database'
import {
  isOpenBotItemStatus,
  type BotItemActor,
  type BotItemStatus
} from '#shared/bots/items/bot-items'
import { BotItemError } from './bot-item-error'
import type { BotItemLinkInput } from './bot-items-input'
import { itemColumns, eventRecordOf, itemRecordOf, linkRecordOf, statusOf } from './bot-items-rows'
import { readBotItemEventsBefore } from './bot-items-view-rows'
import type { BotItemEventRecord, BotItemLinkRecord, BotItemRecord } from './bot-items-schema'

/** The current state and history of one item, as stored, and who may write it. */
export class BotItemsTables {
  constructor(
    private readonly db: SyncDatabase,
    private readonly canMutateSchema: boolean
  ) {}

  get columns() {
    return itemColumns(this.canMutateSchema)
  }

  get(uid: string): BotItemRecord | null {
    const row = this.db.prepare(`SELECT ${this.columns.item} FROM items WHERE uid = ?`).get(uid)
    return row ? itemRecordOf(row) : null
  }

  getStatus(uid: string): BotItemStatus | null {
    const row = this.db.prepare('SELECT status FROM items WHERE uid = ?').get(uid)
    return row ? statusOf(row.status) : null
  }

  /** The item that number names; said in the chat or item of a bot that moved here (`saidBy`), what it named
   *  on the computer it was written on (bot-items-move.ts). */
  byNumber(n: number, saidBy?: string): BotItemRecord | null {
    const { item: columns } = this.columns
    const row = this.db
      .prepare(
        saidBy === undefined
          ? `SELECT ${columns} FROM items WHERE number = ?`
          : `SELECT ${columns}, EXISTS (SELECT 1 FROM sqlite_master WHERE name = 'item_old_numbers') AS moved
             FROM (SELECT 1) LEFT JOIN items ON number = ?`
      )
      .get(n)
    const item = row?.uid ? itemRecordOf(row) : null
    if (saidBy === undefined || !row?.moved || item?.ownerBotId === saidBy) {
      return item
    }
    const old = this.db
      .prepare('SELECT uid FROM item_old_numbers WHERE bot_id = ? AND number = ?')
      .get(saidBy, n)
    // Gone from this computer, it is no other item.
    return old ? this.get(String(old.uid)) : item
  }

  /** The newest item's number, 0 with none. Items are never deleted, so every number up to it is one. */
  newestNumber(): number {
    return Number(this.db.prepare('SELECT MAX(number) AS newest FROM items').get()?.newest ?? 0)
  }

  links(uid: string): BotItemLinkRecord[] {
    const sql = `SELECT ${this.columns.link} FROM item_links WHERE item_uid = ? ORDER BY added_event, ref`
    return this.db
      .prepare(sql)
      .all(uid)
      .flatMap((row) => linkRecordOf(row) ?? [])
  }

  events(uid: string, afterId: number, limit: number): BotItemEventRecord[] {
    const sql = `SELECT ${this.columns.event} FROM item_events WHERE item_uid = ? AND id > ? ORDER BY id LIMIT ?`
    return this.db.prepare(sql).all(uid, afterId, limit).map(eventRecordOf)
  }

  /** The newest `limit` events before `beforeId` (0: the newest of all), oldest first. */
  eventsBefore(uid: string, beforeId: number, limit: number): BotItemEventRecord[] {
    return readBotItemEventsBefore(this.db, this.columns.event, uid, beforeId, limit)
  }

  requireItem(uid: string): BotItemRecord {
    const item = this.get(uid)
    if (!item) {
      throw new BotItemError('not_found', 'No such item.')
    }
    return item
  }

  /** The owner bot only, on an open item: every field and status write. `reopenTo` lets the bot
   *  reopen its own closed item, unless its owner canceled it. */
  requireOwnerWrite(item: BotItemRecord, actor: BotItemActor, reopenTo?: BotItemStatus): void {
    assertBotItemOwnerWrite(item, actor, reopenTo)
    if (isOpenBotItemStatus(item.status)) {
      return
    }
    if (actor.kind === 'bot' && item.status === 'canceled' && this.canceledByOwner(item.uid)) {
      throw new BotItemError(
        'item_closed',
        `Your owner canceled item ${item.number}, so only they can reopen it: ask them to reopen it from the item's status menu.`
      )
    }
  }

  private canceledByOwner(uid: string): boolean {
    const sql = `SELECT ${this.columns.event} FROM item_events WHERE item_uid = ? AND kind = 'status' ORDER BY id DESC LIMIT 1`
    const row = this.db.prepare(sql).get(uid)
    return row !== undefined && eventRecordOf(row).actor.kind === 'owner'
  }

  /** What a Waiting item waits on, as its status event says; null for any other item. */
  waitText(item: BotItemRecord): string | null {
    if (item.status !== 'waiting' || item.waitEvent === null) {
      return null
    }
    const row = this.db
      .prepare(`SELECT ${this.columns.event} FROM item_events WHERE id = ?`)
      .get(item.waitEvent)
    const note = row === undefined ? null : eventRecordOf(row).data.note
    return typeof note === 'string' ? note : null
  }
}

/** The owner-write rules readable from the item alone: its bot's, and open unless this reopens it. */
export function assertBotItemOwnerWrite(
  item: BotItemRecord,
  actor: BotItemActor,
  reopenTo?: BotItemStatus
): void {
  if (actor.kind === 'bot' && actor.botId !== item.ownerBotId) {
    throw new BotItemError(
      'not_owner',
      `Item ${item.number} belongs to another bot. Read it, or ask its bot.`
    )
  }
  assertBotItemOpen(item, reopenTo)
}

/** Links on an open item: any agent attaches its own work (workers it started, PRs, URLs, files) to
 *  any item here; only the item's own agent links another's workers. `startedBy` names a Dispatch's
 *  starting agent, read only for a link by someone else. */
export function assertBotItemAttach(
  item: BotItemRecord,
  actor: BotItemActor,
  links: readonly BotItemLinkInput[],
  startedBy: (dispatchId: string) => string | null
): void {
  if (links.some((link) => link.kind === 'item' && link.ref === String(item.number))) {
    throw new BotItemError('invalid_argument', `Item ${item.number} can't wait for itself.`)
  }
  if (actor.kind === 'bot' && actor.botId !== item.ownerBotId) {
    const other = links.find(
      (link) => link.kind === 'dispatch' && startedBy(link.ref) !== actor.botId
    )
    if (other) {
      throw new BotItemError(
        'not_owner',
        `Item ${item.number} belongs to another bot: link only workers you started, not dispatch:${other.ref}.`
      )
    }
    if (!isOpenBotItemStatus(item.status)) {
      throw new BotItemError('item_closed', `Item ${item.number} is closed. Ask its bot.`)
    }
    return
  }
  assertBotItemOpen(item)
}

function assertBotItemOpen(item: BotItemRecord, reopenTo?: BotItemStatus): void {
  if (isOpenBotItemStatus(item.status)) {
    return
  }
  const closed = item.status === 'done' ? 'done' : 'canceled'
  if (reopenTo !== 'planned' && reopenTo !== 'working') {
    throw new BotItemError(
      'item_closed',
      `Item ${item.number} is ${closed}; reopen it with \`--status planned\` or \`--status in-progress\`, or comment on it.`
    )
  }
}
