// The mail the host owes bot items' chats: written with each write that owes it, read a page at a
// time, oldest first, and marked sent once delivered.
import { BotItemsWrites } from './bot-items-writes'
import { eventRecordOf } from './bot-items-rows'
import type { BotItemMail, BotItemRecord } from './bot-items-schema'

const OWED_MAIL_PAGE = 50

export class BotItemsMailQueue extends BotItemsWrites {
  /** The newest event on this bot's items: what the owner has seen once its Items tab opens. */
  latestEventId(botId: string): number {
    const row = this.db
      .prepare('SELECT COALESCE(MAX(last_event_id), 0) AS id FROM items WHERE owner_bot_id = ?')
      .get(botId)
    return Number(row?.id ?? 0)
  }

  /** Mail the host still owes, a page of writes after `afterAction`, oldest first: one per write
   *  and chat. `through` is the page's last write, or null when none are left. */
  owedMail(afterAction: number): { mails: BotItemMail[]; through: number | null } {
    const rows = this.db
      .prepare(
        `SELECT * FROM item_events WHERE mail = 'owed' AND action IN (
           SELECT DISTINCT action FROM item_events WHERE mail = 'owed' AND action > ?
            ORDER BY action LIMIT ?)
          ORDER BY id`
      )
      .all(afterAction, OWED_MAIL_PAGE)
    const mails = new Map<string, BotItemMail>()
    const items = new Map<string, BotItemRecord | null>()
    let through: number | null = null
    for (const row of rows) {
      const event = eventRecordOf(row)
      let item = items.get(event.itemUid)
      if (item === undefined) {
        item = this.get(event.itemUid)
        items.set(event.itemUid, item)
      }
      through = Math.max(through ?? 0, Number(row.action))
      if (item) {
        const { ownerBotId, chatId } = item
        const key = `${String(row.action)} ${ownerBotId} ${chatId}`
        const mail = mails.get(key)
        if (mail) {
          mail.changes.push({ event, item })
        } else {
          mails.set(key, { id: event.id, ownerBotId, chatId, changes: [{ event, item }] })
        }
      }
    }
    return { mails: [...mails.values()], through }
  }

  markMailSent(eventIds: readonly number[]): void {
    this.transaction(() => {
      this.db
        .prepare(
          "UPDATE item_events SET mail = 'sent' WHERE mail = 'owed' AND id IN (SELECT value FROM json_each(?))"
        )
        .run(JSON.stringify(eventIds))
    })
  }
}
