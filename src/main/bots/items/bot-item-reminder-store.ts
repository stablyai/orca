import { runLifecycleWriteTransaction } from '../../runtime/orchestration/db/lifecycle-write-transaction-runner'
import type SyncDatabase from '../../sqlite/sync-database'
import { BOT_ITEM_MAIL_SENDER } from '#shared/bots/items/bot-item-mail-sender'
import type { BotItemCommitted } from '#shared/bots/items/bot-item-committed'

export class ItemReminderStore {
  constructor(private readonly db: SyncDatabase) {}

  record(event: BotItemCommitted, mail: string, due: number) {
    const binding = event.reminder?.binding
    const prior = this.db
      .prepare(
        "SELECT mail FROM item_reminders WHERE uid=? AND delivery IN ('mailed','wake_pending')"
      )
      .all(event.itemId)
    const guard = prior.length > 0 && event.fromOwningChat
    const result = this.db
      .prepare(
        'INSERT OR IGNORE INTO item_reminders(mail,uid,event,bot,facts,due,delivery) VALUES(?,?,?,?,?,?,?)'
      )
      .run(
        mail,
        event.itemId,
        event.eventId,
        event.botId,
        JSON.stringify({
          ...event,
          reminder: undefined,
          binding,
          askHash: event.reminder?.askHash
        }),
        due,
        guard ? 'origin_unknown' : 'waiting'
      )

    return guard && result.changes ? prior.map((row) => String(row.mail)) : []
  }

  origin(mail: string, delivery: 'feedback' | 'waiting') {
    this.db
      .prepare("UPDATE item_reminders SET delivery=? WHERE mail=? AND delivery='origin_unknown'")
      .run(delivery, mail)
  }

  due(bot: string, now: number) {
    return this.db
      .prepare(
        "SELECT mail,facts FROM item_reminders WHERE bot=? AND verification='pending_verification' AND delivery IN ('waiting','wake_pending') AND due<=? ORDER BY due"
      )
      .all(bot, now)
  }

  pending(bot: string) {
    return this.db
      .prepare(
        "SELECT mail,due FROM item_reminders WHERE bot=? AND verification='pending_verification' AND delivery IN ('waiting','wake_pending')"
      )
      .all(bot)
  }

  stale(mail: string) {
    runLifecycleWriteTransaction(this.db, 'retire_item_reminder', () => {
      const retired = this.db
        .prepare(
          "UPDATE item_reminders SET delivery='stale' WHERE mail=? AND delivery='wake_pending'"
        )
        .run(mail)
      if (retired.changes) {
        this.db
          .prepare(
            "UPDATE messages SET delivery_contract='audit_only' WHERE id=? AND from_handle=? AND read=0 AND delivery_contract='current_delivery'"
          )
          .run(mail, BOT_ITEM_MAIL_SENDER)
      } else {
        this.db
          .prepare("UPDATE item_reminders SET delivery='stale' WHERE mail=? AND delivery='waiting'")
          .run(mail)
      }
    })
  }

  claim(mail: string) {
    const pending = this.db
      .prepare(
        "UPDATE item_reminders SET delivery='wake_pending' WHERE mail=? AND delivery IN ('waiting','wake_pending') AND verification='pending_verification' RETURNING mail"
      )
      .get(mail)

    return Boolean(pending)
  }

  confirm(mail: string, to: string) {
    // A settled wake can still have parked the mail or queued a later pass.
    this.db
      .prepare(`UPDATE item_reminders SET delivery='mailed'
    WHERE mail=? AND delivery='wake_pending'
    AND EXISTS (SELECT 1 FROM messages WHERE id=? AND read=1 AND from_handle=? AND to_handle=?)`)
      .run(mail, mail, BOT_ITEM_MAIL_SENDER, to)
  }

  facts(mail: string) {
    return this.db
      .prepare(
        "SELECT facts FROM item_reminders WHERE mail=? AND delivery IN ('mailed','wake_pending')"
      )
      .get(mail)
  }

  receipt(
    mail: string,
    externalId: string,
    turn: string,
    replyId: string,
    messageId: string,
    hash: string
  ) {
    this.db
      .prepare(
        'INSERT OR IGNORE INTO item_reply_receipts(mail,thread,turn,reply,message,hash) VALUES(?,?,?,?,?,?)'
      )
      .run(mail, externalId, turn, replyId, messageId, hash)
  }

  match(externalId: string, id: string, hash: string) {
    return this.db
      .prepare(`SELECT r.mail,r.facts FROM item_reminders r JOIN item_reply_receipts p ON r.mail=p.mail
 WHERE p.thread=? AND p.message=? AND p.hash=? AND r.verification='pending_verification'`)
      .get(externalId, id, hash)
  }

  cover(mail: string, id: string) {
    this.db
      .prepare(
        "UPDATE item_reminders SET verification='covered',covered_by=? WHERE mail=? AND covered_by IS NULL"
      )
      .run(id, mail)
  }
}
