// The owner's title rename from the panel. Recorded as `edited`, as the bot's own rename is, and mailed
// to the item's chat so the bot sees the new title.
import { BotItemError } from './bot-item-error'
import { assertBotItemVersion } from './bot-items-edits'
import {
  assertBotItemText,
  mailsItemChat,
  type BotItemOwnerActor,
  type BotItemWriteOutcome
} from './bot-items-input'
import { BotItemsOwner } from './bot-items-owner'

export class BotItemsOwnerEdit extends BotItemsOwner {
  ownerEdit(
    uid: string,
    title: string,
    actor: BotItemOwnerActor,
    expectedVersion?: number,
    now = Date.now()
  ): BotItemWriteOutcome {
    assertBotItemText('title', title)
    const next = title.trim()
    if (!next) {
      throw new BotItemError('invalid_argument', 'An item needs a title.')
    }
    return this.transaction(() => {
      const item = this.requireItem(uid)
      assertBotItemVersion(item, expectedVersion)
      if (item.title === next) {
        return { uid, eventId: null, unchanged: true }
      }
      this.writeFields(item, { title: { to: next } })
      const eventId = this.appendEvent(
        uid,
        'edited',
        actor,
        { fields: { title: { from: item.title, to: next } } },
        mailsItemChat(item, actor),
        now
      )
      return { uid, eventId }
    })
  }
}
