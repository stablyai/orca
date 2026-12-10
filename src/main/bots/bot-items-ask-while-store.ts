// Needs you asks kept open only `--while` a worker runs or a time hasn't passed: the questions that
// name one, the ask a set's comment keeps, the worker it links, and Orca's withdrawal once it settles.
import type { BotItemActor } from '../../shared/bots/bot-items'
import {
  botItemAskWhileOf,
  botItemAskWithdrawnNote,
  type BotItemAskWhile,
  type BotItemAskWithdrawn
} from '../../shared/bots/bot-item-ask-while'
import {
  linkWords,
  uniqueBotItemLinks,
  type BotItemBotActor,
  type BotItemSetInput
} from './bot-items-input'
import { eventRecordOf } from './bot-items-rows'
import type { BotItemRecord } from './bot-items-schema'
import { BotItemsTables } from './bot-items-tables'

/** Orca's own move: an ask whose `--while` settled is withdrawn. */
export const BOT_ITEM_ASK_WITHDRAWN = 'ask-withdrawn'

function parseJson(value: unknown): unknown {
  if (typeof value !== 'string') {
    return null
  }
  try {
    return JSON.parse(value)
  } catch {
    return null
  }
}

export class BotItemsAskWhile extends BotItemsTables {
  /** Needs you items whose question names what keeps it open (`--while`), with that question. */
  askWhileQuestions(): { uid: string; questionEvent: number; askWhile: BotItemAskWhile }[] {
    return this.db
      .prepare(
        `SELECT items.uid, items.question_event, json_extract(item_events.data, '$.while') AS while_json
           FROM items JOIN item_events ON item_events.id = items.question_event
          WHERE items.status = 'needs_you'
            AND json_extract(item_events.data, '$.while') IS NOT NULL
          ORDER BY items.number`
      )
      .all()
      .flatMap((row) => {
        const askWhile = botItemAskWhileOf(parseJson(row.while_json))
        return askWhile && typeof row.question_event === 'number'
          ? [{ uid: String(row.uid), questionEvent: row.question_event, askWhile }]
          : []
      })
  }

  /** Orca withdraws an ask whose `--while` settled: back to In progress, its bot mailed. Only while
   *  that question is still the item's, so an answer or a new ask that came first wins. */
  withdrawAsk(
    uid: string,
    questionEvent: number,
    withdrawn: BotItemAskWithdrawn,
    now = Date.now()
  ): number | null {
    return this.transaction(() => {
      const item = this.get(uid)
      if (item?.status !== 'needs_you' || item.questionEvent !== questionEvent) {
        return null
      }
      const actor: BotItemActor = { kind: 'orca', why: BOT_ITEM_ASK_WITHDRAWN }
      // The questions a late reply may still name: the item's question and the ask it waited on.
      const asked = [...new Set([questionEvent, this.waitingAsk(item) ?? questionEvent])]
      this.writeStatus(uid, 'working', null, actor, now)
      const data = {
        from: 'needs_you',
        to: 'working',
        cause: 'withdrawn',
        withdrawn,
        asked,
        note: botItemAskWithdrawnNote(withdrawn)
      }
      return this.appendEvent(uid, 'status', actor, data, true, now)
    })
  }

  /** Orca's withdrawals whose mail is still owed, as a crash before the send left them. */
  owedWithdrawals(): number[] {
    return this.db
      .prepare(
        `SELECT id FROM item_events WHERE mail = 'owed' AND kind = 'status'
           AND json_extract(actor, '$.kind') = 'orca' AND json_extract(actor, '$.why') = ?`
      )
      .all(BOT_ITEM_ASK_WITHDRAWN)
      .map((row) => Number(row.id))
  }

  /** Of these events, the ones whose mail is still owed. */
  stillOwed(eventIds: readonly number[]): number[] {
    if (eventIds.length === 0) {
      return []
    }
    return this.db
      .prepare(
        `SELECT id FROM item_events WHERE mail = 'owed'
           AND id IN (SELECT value FROM json_each(?))`
      )
      .all(JSON.stringify(eventIds))
      .map((row) => Number(row.id))
  }

  /** What keeps the comment's ask open: this set's `--while`, or, for a Needs you comment that asks
   *  nothing on an item already waiting on an ask, that ask's own, since the comment becomes the
   *  item's question while the ask still waits. */
  protected askWhileOfComment(
    item: BotItemRecord,
    changes: BotItemSetInput
  ): { while?: BotItemAskWhile } {
    if (changes.askWhile) {
      return { while: changes.askWhile }
    }
    if (changes.ask || changes.status !== 'needs_you' || item.status !== 'needs_you') {
      return {}
    }
    const ask = this.waitingAsk(item)
    const row =
      ask === null ? undefined : this.db.prepare('SELECT * FROM item_events WHERE id = ?').get(ask)
    const kept = row === undefined ? null : botItemAskWhileOf(eventRecordOf(row).data.while)
    return kept ? { while: kept } : {}
  }

  /** The worker `--while` names, linked unless the item links it already; past the item's link
   *  bound the whole set is refused. */
  protected linkAskWhile(
    item: BotItemRecord,
    changes: BotItemSetInput,
    actor: BotItemBotActor,
    mail: boolean,
    now: number
  ): number | null {
    const held = this.links(item.uid)
    const fresh = uniqueBotItemLinks(changes.askWhileLinks ?? []).filter(
      (link) => !held.some((entry) => entry.kind === link.kind && entry.ref === link.ref)
    )
    if (fresh.length === 0) {
      return null
    }
    const eventId = this.appendEvent(
      item.uid,
      'linked',
      actor,
      { links: fresh.map(linkWords) },
      mail,
      now
    )
    this.insertLinks(item.uid, fresh, eventId)
    return eventId
  }
}
