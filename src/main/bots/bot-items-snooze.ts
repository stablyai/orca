// A bot snoozing its own open item, or bringing it back. It mails nobody, and nothing wakes when it ends.
import { BOT_ITEM_SNOOZE_MAX_MS } from '../../shared/bots/bot-item-snooze'
import { isBotItemSnoozed, type BotItemActor } from '../../shared/bots/bot-items'
import { BotItemError } from './bot-item-error'
import { assertBotItemVersion, BotItemsEdits } from './bot-items-edits'
import type { BotItemBotActor, BotItemWriteOutcome } from './bot-items-input'

export class BotItemsSnooze extends BotItemsEdits {
  /** `until` null brings the item back, whoever snoozed it. */
  snooze(
    uid: string,
    until: number | null,
    actor: BotItemBotActor,
    expectedVersion?: number,
    now = Date.now()
  ): BotItemWriteOutcome {
    if (until !== null && (until <= now || until > now + BOT_ITEM_SNOOZE_MAX_MS)) {
      throw new BotItemError('invalid_argument', 'Snooze until a time within the next year.')
    }
    return this.transaction(() => {
      const item = this.requireItem(uid)
      this.requireOwnerWrite(item, actor)
      assertBotItemVersion(item, expectedVersion)
      if (until === null) {
        if (!isBotItemSnoozed(item, now)) {
          return { uid, eventId: null, unchanged: true }
        }
        this.writeSnooze(uid, null)
        return { uid, eventId: this.appendEvent(uid, 'unsnoozed', actor, {}, false, now) }
      }
      if (item.status === 'needs_you') {
        throw new BotItemError(
          'invalid_argument',
          `Item ${item.number} is Needs you: it waits on your owner, so it can't be snoozed.`
        )
      }
      if (item.assigneeKind === 'owner') {
        throw new BotItemError(
          'invalid_argument',
          `Item ${item.number} is assigned to your owner, so you can't snooze it.`
        )
      }
      if (item.snoozedUntil === until) {
        return { uid, eventId: null, unchanged: true }
      }
      this.writeSnooze(uid, until)
      return { uid, eventId: this.appendEvent(uid, 'snoozed', actor, { until }, false, now) }
    })
  }

  /** An item handed to someone else comes back now; one the owner takes keeps its snooze. */
  protected endSnoozeOnReassign(
    uid: string,
    to: 'bot' | 'owner',
    actor: BotItemActor,
    now: number
  ): void {
    if (to === 'bot' || actor.kind === 'bot') {
      this.endSnooze(uid, actor, now)
    }
  }
}
