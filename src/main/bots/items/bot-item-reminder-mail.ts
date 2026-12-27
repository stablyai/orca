import { BOT_ITEM_MAIL_SENDER } from '../../../shared/bots/items/bot-item-mail-sender'
import { normalizeBotItemOwner } from '../../../shared/bots/items/bot-item-owner'
import { botItemEventId } from '../../../shared/bots/items/bot-items'
import { slackThreadUrl } from '../../../shared/connectors/slack-mirror-state'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { Reminder } from './bot-item-reminders'

export function ensureReminderTables(db: OrchestrationDb) {
  db.db.exec(`CREATE TABLE IF NOT EXISTS item_reminders(
 mail TEXT PRIMARY KEY, uid TEXT NOT NULL, event INTEGER NOT NULL, bot TEXT NOT NULL,
 facts TEXT NOT NULL, due INTEGER NOT NULL, delivery TEXT NOT NULL,
 covered_by TEXT, verification TEXT NOT NULL DEFAULT 'pending_verification', UNIQUE(uid,event));
 CREATE TRIGGER IF NOT EXISTS retire_stale_item_reminder AFTER UPDATE OF delivery ON item_reminders
 WHEN NEW.delivery='stale' AND OLD.delivery='wake_pending'
 BEGIN
   UPDATE messages SET delivery_contract='audit_only'
   WHERE id=NEW.mail AND from_handle='${BOT_ITEM_MAIL_SENDER}' AND read=0 AND delivery_contract='current_delivery';
 END;
 CREATE INDEX IF NOT EXISTS item_reminders_due ON item_reminders(bot,delivery,due);
 CREATE TABLE IF NOT EXISTS item_reply_receipts(
 mail TEXT NOT NULL, thread TEXT NOT NULL, turn TEXT NOT NULL, reply TEXT NOT NULL,
 message TEXT NOT NULL, hash TEXT NOT NULL, PRIMARY KEY(thread,message), UNIQUE(reply))`)
}

export async function deliverItemReminder(
  db: OrchestrationDb,
  mail: string,
  event: Reminder,
  item: { number: number },
  recipient: { id: string; name: string; sessionId: string },
  wake: (to: string) => void | Promise<void>
) {
  const to = `orca_session_id:${recipient.sessionId}`
  const url = slackThreadUrl(event.binding.externalId)
  if (!url) {
    return
  }
  // A crash on either side of insert resumes by the same message primary key.
  const pending = db.db
    .prepare(
      "UPDATE item_reminders SET delivery='wake_pending' WHERE mail=? AND delivery IN ('waiting','wake_pending') AND verification='pending_verification' RETURNING mail"
    )
    .get(mail)
  if (!pending) {
    return
  }
  const stored =
    db.inbox.getMessageById(mail) ??
    db.messages.insertMessage({
      id: mail,
      from: BOT_ITEM_MAIL_SENDER,
      to,
      type: 'status',
      orcaAuthored: 'item-mail',
      subject: `Check the original Slack thread for Item #${item.number}`,
      body: `Item #${item.number} / ${botItemEventId(event.eventId)} changed to ${event.status}. Reply coverage is unverified. Check ${url} and the Item. This reminder does not authorize posting. Check for an existing reply before considering follow-up. Do not change the Item to acknowledge this reminder.`,
      payload: JSON.stringify({
        itemOwner: normalizeBotItemOwner(recipient.id, recipient.name),
        reminder: {
          itemId: event.itemId,
          eventId: event.eventId,
          botId: event.botId,
          status: event.status,
          occurredAt: event.occurredAt,
          binding: event.binding
        },
        kind: 'item-thread-reminder'
      })
    })
  if (stored?.from_handle !== BOT_ITEM_MAIL_SENDER || stored.to_handle !== to) {
    return
  }
  if (!stored.read && !stored.delivered_at) {
    await wake(to)
  }
  // A settled wake can still have parked the mail or queued a later pass.
  db.db
    .prepare(`UPDATE item_reminders SET delivery='mailed'
    WHERE mail=? AND delivery='wake_pending'
    AND EXISTS (SELECT 1 FROM messages WHERE id=? AND read=1 AND from_handle=? AND to_handle=?)`)
    .run(mail, mail, BOT_ITEM_MAIL_SENDER, to)
}
