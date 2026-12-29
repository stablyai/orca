// What Orca itself writes on items: a worker started for one, a usage-limit wait, a linked automation that
// ended, a check-back on a long wait, and its own plain lines.
import type SyncDatabase from '../../sqlite/sync-database'
import { isOpenBotItemStatus, type BotItemActor } from '#shared/bots/items/bot-items'
import type { ItemWaitEnded } from '#shared/automations/item-wait-events'
import { runWaitingCheckBacks } from './bot-item-waiting-check-back-sql'
import { assertBotItemText, mailsItemChat, type BotItemWriteOutcome } from './bot-items-input'
import type { BotItemsReads } from './bot-items-reads'
import { eventRecordOf } from './bot-items-rows'
import type { BotItemRecord } from './bot-items-schema'
import type { BotItemsTables } from './bot-items-tables'
import type { BotItemSteps } from './bot-item-steps'
import type { BotItemTransactions } from './bot-item-transactions'

/** Orca's own wait: every worker on the item stopped on its agent's usage limit. */
export const BOT_ITEM_USAGE_LIMIT_WAIT = 'usage-limit'

export class BotItemOrcaWrites {
  constructor(
    private readonly db: SyncDatabase,
    private readonly readOnly: boolean,
    private readonly tables: Pick<BotItemsTables, 'get' | 'links' | 'requireItem' | 'waitText'>,
    private readonly reads: Pick<BotItemsReads, 'itemsLinking'>,
    private readonly transactions: Pick<BotItemTransactions, 'appendEvent' | 'run'>,
    private readonly steps: Pick<
      BotItemSteps,
      'insertLinks' | 'moveToWait' | 'moveToWorking' | 'picksUpOnWorker'
    >
  ) {}

  /** A worker started for an item (`worker-start --item`): linked once, and when the item's own agent
   *  started it, Planned, Waiting or Needs you with no open question moves to In progress; anyone else's never moves it. A
   *  closed item takes no link (a retry keeps its first start's item). `starter`: the starting agent and chat, whose write it is, as
   *  `item link` would be; Orca's own catch-up when that chat is unknown. */
  linkStartedWorker(
    uid: string,
    dispatchId: string,
    starter: { botId: string | null; chatId: string | null; resumeWait?: number },
    now = Date.now()
  ): number | null {
    return this.transactions.run(() => {
      const item = this.tables.get(uid)
      if (!item || !isOpenBotItemStatus(item.status)) {
        return null
      }
      const { botId, chatId, resumeWait } = starter
      const linked = this.tables
        .links(uid)
        .some((l) => l.kind === 'dispatch' && l.ref === dispatchId)
      const actor: BotItemActor =
        botId && chatId ? { kind: 'bot', botId, chatId } : { kind: 'orca', why: 'worker-start' }
      const mail = mailsItemChat(item, actor)
      let eventId: number | null = null
      if (resumeWait !== undefined) {
        // A newer wait takes precedence over a follow-up still launching.
        if (!linked || item.waitEvent !== resumeWait) {
          return null
        }
      } else {
        if (linked) {
          return null
        }
        const links = { links: [`dispatch:${dispatchId}`] }
        eventId = this.transactions.appendEvent(uid, 'linked', actor, links, mail, now)
        this.steps.insertLinks(uid, [{ kind: 'dispatch', ref: dispatchId }], eventId)
      }
      // A question still open keeps the item on its owner: the answer moves it on.
      if (this.steps.picksUpOnWorker(item, botId)) {
        eventId = this.steps.moveToWorking(item, actor, mail, now)
      }
      return eventId
    })
  }

  /** Orca's usage-limit wait: `text` (when it resets) moves an In progress item to Waiting; null moves
   *  one Orca set Waiting this way back to In progress. Anyone else's status is left alone. */
  usageLimitWait(
    uid: string,
    text: string | null,
    now = Date.now(),
    expectedVersion?: number
  ): number | 'stale' | null {
    return this.transactions.run(() => {
      const item = this.tables.get(uid)
      if (item && expectedVersion !== undefined && item.version !== expectedVersion) {
        return 'stale'
      }
      const actor: BotItemActor = { kind: 'orca', why: BOT_ITEM_USAGE_LIMIT_WAIT }
      if (item?.status === 'working' && text !== null) {
        return this.steps.moveToWait(item, text, actor, false, now)
      }
      if (item?.status !== 'waiting' || item.waitEvent === null) {
        return null
      }
      const row = this.db.prepare('SELECT * FROM item_events WHERE id = ?').get(item.waitEvent)
      const by = row === undefined ? null : eventRecordOf(row).actor
      if (by?.kind !== 'orca' || by.why !== BOT_ITEM_USAGE_LIMIT_WAIT) {
        return null
      }
      if (text !== null) {
        return text === this.tables.waitText(item)
          ? null
          : this.steps.moveToWait(item, text, actor, false, now)
      }
      return this.steps.moveToWorking(item, actor, false, now)
    })
  }

  /** A linked automation ended: one line on each item linking it, owing no mail (its run, if any,
   *  already went to its chat). */
  waitEnded(ended: ItemWaitEnded, now = Date.now()): Pick<BotItemRecord, 'uid' | 'ownerBotId'>[] {
    return this.transactions.run(() =>
      this.reads.itemsLinking('automation', [ended.id]).flatMap((uid) => {
        const item = this.tables.get(uid)
        if (!item) {
          return []
        }
        this.transactions.appendEvent(
          uid,
          'wait_ended',
          { kind: 'orca', why: 'wait' },
          ended,
          false,
          now
        )
        return [{ uid, ownerBotId: item.ownerBotId }]
      })
    )
  }

  /** Items Orca set Waiting for a usage limit, linked to a worker or not. */
  usageLimitWaitUids(): string[] {
    return this.db
      .prepare(
        `SELECT items.uid FROM items JOIN item_events ON item_events.id = items.wait_event
         WHERE items.status = 'waiting' AND json_extract(item_events.actor, '$.kind') = 'orca'
           AND json_extract(item_events.actor, '$.why') = ?`
      )
      .all(BOT_ITEM_USAGE_LIMIT_WAIT)
      .map((row) => String(row.uid))
  }

  /** Note-only Waiting items past 3 days: one Orca check-back comment per Waiting episode. */
  waitingCheckBacks(now = Date.now(), bots: readonly string[] = [], skip: readonly string[] = []) {
    const tx = <T>(write: () => T) => this.transactions.run(write)
    const add = (u: string, a: BotItemActor, d: Record<string, unknown>, t: number) =>
      this.transactions.appendEvent(u, 'commented', a, d, true, t)
    return runWaitingCheckBacks({ db: this.db, readOnly: this.readOnly, tx, add }, now, bots, skip)
  }

  /** Orca's own line on an item, such as why a worker started for it had to start in a terminal.
   *  It mails no chat: the starter already read the same reason in its receipt. */
  orcaComment(uid: string, text: string, why: string, now = Date.now()): BotItemWriteOutcome {
    assertBotItemText('text', text)
    return this.transactions.run(() => {
      this.tables.requireItem(uid)
      // A replayed terminal fallback names the same dispatch. Keep the first note.
      if (why === 'worker-start') {
        const marker = /^Worker dispatch:(\S+) started in a terminal\./.exec(text)
        if (marker) {
          const prefix = `Worker dispatch:${marker[1]} started in a terminal.`
          const existing = this.db
            .prepare(
              `SELECT id FROM item_events
               WHERE item_uid = ? AND kind = 'commented'
                 AND json_extract(actor, '$.kind') = 'orca'
                 AND json_extract(actor, '$.why') = 'worker-start'
                 AND substr(json_extract(data, '$.text'), 1, ?) = ?
               LIMIT 1`
            )
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the SELECT returns the event id column.
            .get(uid, prefix.length, prefix) as { id: number } | undefined
          if (existing) {
            return { uid, eventId: existing.id }
          }
        }
      }
      const eventId = this.transactions.appendEvent(
        uid,
        'commented',
        { kind: 'orca', why },
        { text },
        false,
        now
      )
      return { uid, eventId }
    })
  }
}
