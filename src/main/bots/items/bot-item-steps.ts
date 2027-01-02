// The row-level steps writes share, each run inside its write's transaction: a status move, a wait, a
// snooze and new links.
import type SyncDatabase from '../../sqlite/sync-database'
import {
  isOpenBotItemStatus,
  type BotItemActor,
  type BotItemStatus
} from '../../../shared/bots/items/bot-items'
import {
  assertBotItemLinkRoom,
  linkWords,
  mailsItemChat,
  type BotItemLinkInput,
  type BotItemWriteOutcome
} from './bot-items-input'
import { BOT_ITEM_WAITED_FOR_CLOSED_WHY, waitersLine } from './bot-item-waits-for-item'
import type { BotItemRecord } from './bot-items-schema'
import type { BotItemsTables } from './bot-items-tables'
import type { BotItemTransactions } from './bot-item-transactions'

export class BotItemSteps {
  constructor(
    private readonly db: SyncDatabase,
    private readonly tables: Pick<BotItemsTables, 'byNumber' | 'get' | 'links'>,
    private readonly transactions: Pick<BotItemTransactions, 'appendEvent' | 'waitingAsk'>
  ) {}

  /** Status, keeping the Needs you question only while it is Needs you and the close note only while
   *  it is closed; any move ends a wait, which `moveToWait` names again for Waiting. A new question or a
   *  close brings a snoozed item back now. A close ends the waits for it and says which. */
  writeStatus(
    uid: string,
    status: BotItemStatus,
    question: number | null,
    actor: BotItemActor,
    now: number,
    closeNote: string | null = null
  ): BotItemWriteOutcome['advice'] {
    const closed = !isOpenBotItemStatus(status)
    if (closed || status === 'needs_you') {
      this.endSnooze(uid, actor, now)
    }
    if (closed) {
      // Closed itself before its chat heard: nothing is left to tell.
      this.db
        .prepare(
          `UPDATE item_events SET mail = NULL WHERE item_uid = ? AND mail = 'owed'
             AND json_extract(actor, '$.why') = '${BOT_ITEM_WAITED_FOR_CLOSED_WHY}'`
        )
        .run(uid)
    }
    this.db
      .prepare(
        `UPDATE items SET status = ?, question_event = ?, close_note = ?, closed_at = ?,
           wait_event = NULL WHERE uid = ?`
      )
      .run(
        status,
        status === 'needs_you' ? question : null,
        closed ? closeNote : null,
        closed ? now : null,
        uid
      )
    return closed ? this.endWaitsFor(uid, actor, now) : undefined
  }

  /** Says on each item Waiting for this one that it closed, mailing its chat unless that chat closed
   *  it: that one is told in the write's answer. */
  endWaitsFor(uid: string, actor: BotItemActor, now: number): BotItemWriteOutcome['advice'] {
    const closed = this.tables.get(uid)
    if (!closed) {
      return undefined
    }
    // Never its title: whoever reads the waiting item, now or later, may not see this one.
    const text = `Item ${closed.number} is ${closed.status === 'done' ? 'Done' : 'Canceled'}.`
    const data = { text, closed: closed.number }
    const here = this.db
      .prepare(
        `SELECT uid FROM items WHERE status = 'waiting'
           AND uid IN (SELECT item_uid FROM item_links WHERE kind = 'item' AND ref = ?)
           ORDER BY number`
      )
      .all(String(closed.number))
      .flatMap((row) => this.tables.get(String(row.uid)) ?? [])
      .filter((item) => {
        const mails = actor.kind === 'orca' || mailsItemChat(item, actor)
        const owed = mails && item.assigneeKind !== 'owner'
        const by = { kind: 'orca', why: BOT_ITEM_WAITED_FOR_CLOSED_WHY } as const
        this.transactions.appendEvent(item.uid, 'commented', by, data, owed, now)
        return !mails
      })
    return here.length > 0
      ? {
          codes: ['waited_for_closed'],
          tip: waitersLine(
            closed.number,
            here.map(({ number }) => number)
          )
        }
      : undefined
  }

  /** A move to Waiting and its status event, whose note says what it waits on. */
  moveToWait(
    item: BotItemRecord,
    note: string,
    actor: BotItemActor,
    mail: boolean,
    now: number
  ): number {
    this.writeStatus(item.uid, 'waiting', null, actor, now)
    const data = { from: item.status, to: 'waiting', note }
    const eventId = this.transactions.appendEvent(item.uid, 'status', actor, data, mail, now)
    this.db.prepare('UPDATE items SET wait_event = ? WHERE uid = ?').run(eventId, item.uid)
    return eventId
  }

  moveToWorking(item: BotItemRecord, actor: BotItemActor, mail: boolean, now: number) {
    this.writeStatus(item.uid, 'working', null, actor, now)
    const moved = { from: item.status, to: 'working' }
    return this.transactions.appendEvent(item.uid, 'status', actor, moved, mail, now)
  }

  /** Whether a worker its own agent started or linked moves the item to In progress. */
  picksUpOnWorker(item: BotItemRecord, botId: string | null): boolean {
    return (
      botId === item.ownerBotId &&
      (item.status === 'planned' ||
        item.status === 'waiting' ||
        (item.status === 'needs_you' && this.transactions.waitingAsk(item) === null))
    )
  }

  /** The owner's snooze, or null to bring the item back. */
  writeSnooze(uid: string, until: number | null): void {
    this.db.prepare('UPDATE items SET snoozed_until = ? WHERE uid = ?').run(until, uid)
  }

  /** Brings the item back from a snooze; one still running says in Activity that it ended early. */
  endSnooze(uid: string, actor: BotItemActor, now: number): void {
    const row = this.db.prepare('SELECT snoozed_until FROM items WHERE uid = ?').get(uid)
    const until = typeof row?.snoozed_until === 'number' ? row.snoozed_until : null
    if (until === null) {
      return
    }
    this.writeSnooze(uid, null)
    if (until > now) {
      this.transactions.appendEvent(uid, 'unsnoozed', actor, { early: true }, false, now)
    }
  }

  /** Says which linked items are closed already: no close is left to wait for. */
  closedLinksAdvice(links: readonly BotItemLinkInput[]): Pick<BotItemWriteOutcome, 'advice'> {
    const tip = links
      .flatMap((link) =>
        link.kind === 'item' ? (this.tables.byNumber(Number(link.ref)) ?? []) : []
      )
      .filter(({ status }) => !isOpenBotItemStatus(status))
      .map(({ number, status }) => `Item ${number} is already ${status}.`)
    return tip.length > 0 ? { advice: { codes: ['already_closed'], tip: tip.join('\n') } } : {}
  }

  /** Adds the links not there yet, each once, within the item's link bound. */
  insertLinks(uid: string, links: readonly BotItemLinkInput[], eventId: number): void {
    const held = new Set(this.tables.links(uid).map(linkWords))
    const fresh = new Map<string, BotItemLinkInput>()
    for (const link of links) {
      if (!held.has(linkWords(link))) {
        fresh.set(linkWords(link), link)
      }
    }
    assertBotItemLinkRoom(held.size, fresh.size)
    const insert = this.db.prepare(
      `INSERT INTO item_links (item_uid, kind, ref, added_event) VALUES (?, ?, ?, ?)
       ON CONFLICT (item_uid, kind, ref) DO NOTHING`
    )
    for (const link of fresh.values()) {
      insert.run(uid, link.kind, link.ref, eventId)
    }
  }
}
