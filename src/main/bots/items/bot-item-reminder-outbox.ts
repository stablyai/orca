import { createHash } from 'node:crypto'
import { botItemAskOf, botItemAskText } from '../../../shared/bots/items/bot-item-ask'
import type {
  BotItemCommitted,
  ItemReminderScope
} from '../../../shared/bots/items/bot-item-committed'
import type SyncDatabase from '../../sqlite/sync-database'
import { eventRecordOf } from './bot-items-rows'

function questionHash(db: SyncDatabase, event: BotItemCommitted, sessionId: string) {
  if (event.status !== 'needs_you' || !event.fromOwningChat) {
    return
  }
  const row = db
    .prepare(`SELECT q.* FROM items i JOIN item_events q ON q.id=i.question_event AND q.item_uid=i.uid
 JOIN item_events s ON s.item_uid=i.uid AND s.action=q.action
 WHERE i.uid=? AND s.id=? AND q.kind='commented' AND s.kind='status'`)
    .get(event.itemId, event.eventId)
  if (!row) {
    return
  }
  const { actor, data } = eventRecordOf(row)
  if (
    actor.kind !== 'bot' ||
    actor.botId !== event.botId ||
    actor.chatId !== event.chatId ||
    data.askedInConversation !== sessionId ||
    data.images
  ) {
    return
  }
  const ask = botItemAskOf(data)
  if (!ask || data.text !== botItemAskText(ask)) {
    return
  }
  return createHash('sha256').update(data.text).digest('hex')
}

/** The host snapshots eligible links before dispatch. Only the Item transaction can enqueue. */
export function stageItemReminders(
  db: SyncDatabase,
  scope: ItemReminderScope | undefined,
  signals: BotItemCommitted[]
) {
  if (!scope) {
    return
  }
  for (const event of signals) {
    const binding = scope.threads.get(event.chatId)
    if (event.botId !== scope.botId || !binding) {
      continue
    }
    const askHash = questionHash(db, event, binding.sessionId)
    event.reminder = { binding, ...(askHash ? { askHash } : {}) }
    db.exec(`CREATE TABLE IF NOT EXISTS item_reminder_outbox(
 bot TEXT NOT NULL,event INTEGER NOT NULL,facts TEXT NOT NULL,PRIMARY KEY(bot,event)) WITHOUT ROWID`)
    db.prepare('INSERT INTO item_reminder_outbox(bot,event,facts) VALUES(?,?,?)').run(
      event.botId,
      event.eventId,
      JSON.stringify(event)
    )
  }
}
