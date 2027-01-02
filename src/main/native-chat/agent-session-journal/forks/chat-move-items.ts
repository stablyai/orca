// A moved bot's chats name its items, their events and its other chats by what those are called here. What
// people and agents wrote stays as it is (bot-items-move.ts).
import { botItemEventId, parseBotItemEventId } from '#shared/bots/items/bot-items'
import type { MovedItemIds } from '../../../bots/items/bot-moved-items'
import type { JournalReplacementItem } from '../context-epochs/journal-epoch-replacement'

/** Only decoded bodies on the incoming side are mutated. */
export function moveItemIds(
  body: JournalReplacementItem['body'],
  { ids, numbers, events }: MovedItemIds
): void {
  if (body.kind !== 'bot-item-note') {
    return
  }
  if (typeof body.by === 'object') {
    body.by.chatId = ids[body.by.chatId] ?? body.by.chatId
  }
  for (const entry of body.entries) {
    entry.number = numbers[entry.number] ?? entry.number
    const question = entry.event === 'commented' ? entry.question : undefined
    const asked = parseBotItemEventId(question?.id ?? '')
    if (question && asked !== null) {
      question.id = botItemEventId(asked + events)
    }
  }
}
