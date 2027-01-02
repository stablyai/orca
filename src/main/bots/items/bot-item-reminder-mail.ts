import { BOT_ITEM_MAIL_SENDER } from '#shared/bots/items/bot-item-mail-sender'
import { normalizeBotItemOwner } from '#shared/bots/items/bot-item-owner'
import { botItemEventId } from '#shared/bots/items/bot-items'
import { slackThreadUrl } from '#shared/connectors/slack-mirror-state'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { ReminderRemote } from './bot-item-reminder-ops'
import type { Reminder } from './bot-item-reminders'

export async function deliverItemReminder(
  db: OrchestrationDb,
  store: ReminderRemote,
  mail: string,
  event: Reminder,
  item: { number: number },
  recipient: { id: string; name: string; sessionId: string },
  wake: (to: string, retryId?: string) => void | Promise<void>
) {
  const to = `orca_session_id:${recipient.sessionId}`
  const url = slackThreadUrl(event.binding.externalId)
  if (!url) {
    return
  }
  // A crash on either side of insert resumes by the same message primary key.
  const existing = db.inbox.getMessageById(mail)
  const stored =
    existing ??
    db.messages.insertMessage({
      id: mail,
      from: BOT_ITEM_MAIL_SENDER,
      to,
      type: 'status',
      orcaAuthored: 'item-mail',
      requirePendingItemReminder: true,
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
    await wake(to, existing?.id)
  }
  await store.confirm(mail, to)
}
