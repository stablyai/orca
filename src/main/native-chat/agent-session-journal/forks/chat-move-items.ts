// A moved bot's items have other numbers here, and its chats say them in links and in its item notes.
import { botItemEventId, parseBotItemEventId } from '#shared/bots/items/bot-items'
import { moveItemLinks, type MovedItemIds } from '../../../bots/items/bot-moved-items'
import type { JournalReplacementItem } from '../context-epochs/journal-epoch-replacement'

type Body = JournalReplacementItem['body']

/** Only decoded bodies on the incoming side are mutated. */
export function moveItemIds(body: Body, { ids, numbers, events }: MovedItemIds): void {
  const links = (text: string) => moveItemLinks(text, numbers)
  if (body.kind === 'message') {
    for (const block of body.blocks) {
      if (block.type === 'text') {
        block.text = links(block.text)
      }
    }
  }
  if (body.kind !== 'bot-item-note') {
    return
  }
  if (typeof body.by === 'object') {
    body.by.chatId = ids[body.by.chatId] ?? body.by.chatId
  }
  for (const entry of body.entries) {
    entry.number = numbers[entry.number] ?? entry.number
    if (entry.event === 'status' && entry.note) {
      entry.note = links(entry.note)
    }
    if (entry.event === 'edited' && entry.doneMeans) {
      entry.doneMeans = links(entry.doneMeans)
    }
    if (entry.event === 'commented') {
      entry.text = links(entry.text)
      const asked = parseBotItemEventId(entry.question?.id ?? '')
      if (entry.question && asked !== null) {
        entry.question = { id: botItemEventId(asked + events), text: links(entry.question.text) }
      }
    }
  }
}
