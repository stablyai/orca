// A bot's open question on a Needs you item, as a withdraw names it, and the withdraw itself.
import { botItemQuestionShape } from '../../shared/bots/bot-item-ask'
import { BOT_ITEM_LIMITS, botItemEventId } from '../../shared/bots/bot-items'
import { BotItemError } from './bot-item-error'
import { waitingAskOf } from './bot-item-waiting-ask-keep'
import { mailsItemChat, type BotItemBotActor, type BotItemWriteOutcome } from './bot-items-input'
import { eventRecordOf, optionalInteger } from './bot-items-rows'
import type { BotItemRecord } from './bot-items-schema'
import { BotItemsTables } from './bot-items-tables'

export class BotItemsAsks extends BotItemsTables {
  /** A read snapshot that rolls back is open: reads in it don't keep waiting asks either. */
  protected snapshot = false

  protected override waitingAsk(item: Pick<BotItemRecord, 'uid'>): number | null {
    // A snapshot's keeps go to a list nobody saves: its rollback would undo them anyway.
    return this.snapshot
      ? waitingAskOf(this.db, item.uid, this.keepsWaitingAsks(), [])
      : super.waitingAsk(item)
  }

  /** The owning bot's question a Needs you item waits on, as a withdraw names it: the waiting
   *  ask, else the Needs you comment that asked nothing, else the newest move to Needs you. Null
   *  for any other status, when the owner, not the bot, put it on Needs you, and when its ask was
   *  already answered or ended while the item stayed on Needs you. */
  protected openAskOf(item: BotItemRecord): number | null {
    if (item.status !== 'needs_you') {
      return null
    }
    const waiting = this.waitingAsk(item)
    const anchor = waiting ?? item.questionEvent ?? this.latestNeedsYouMove(item.uid)
    if (anchor === null) {
      return null
    }
    const row = this.db.prepare('SELECT * FROM item_events WHERE id = ?').get(anchor)
    const event = row === undefined ? null : eventRecordOf(row)
    const by = event?.actor
    if (by?.kind !== 'bot' || by.botId !== item.ownerBotId) {
      return null
    }
    // An ask with decisions that no longer waits was answered or ended: nothing open to take back.
    const answered =
      waiting === null &&
      event?.kind === 'commented' &&
      botItemQuestionShape(event.data).decisions.length > 0
    return answered ? null : anchor
  }

  /** Each item's open ask, by uid, for the items that have one. */
  protected openAsksOf(items: readonly BotItemRecord[]): Record<string, string> {
    const openAsks: Record<string, string> = {}
    for (const item of items) {
      const ask = this.openAskOf(item)
      if (ask !== null) {
        openAsks[item.uid] = botItemEventId(ask)
      }
    }
    return openAsks
  }

  private latestNeedsYouMove(uid: string): number | null {
    const row = this.db
      .prepare(
        `SELECT id FROM item_events WHERE item_uid = ? AND kind = 'status'
           AND json_extract(data, '$.to') = 'needs_you' ORDER BY id DESC LIMIT 1`
      )
      .get(uid)
    return row ? optionalInteger(row, 'id') : null
  }

  /** The bot takes back its open question, named by `ask`, once what it asked for is no longer
   *  needed: the item returns to In progress with the reason as its line. A question already
   *  answered, replaced or closed is refused, so a late withdraw never overrides the owner. A
   *  snooze stays. `closedChatId`: another chat withdrew it while this chat, the item's chat it
   *  checked, was confirmed closed, so the mail falling back to that chat is only its own echo. A
   *  check of a chat the item has since left counts for nothing. */
  withdrawAsk(
    uid: string,
    ask: number,
    reason: string,
    actor: BotItemBotActor,
    now = Date.now(),
    closedChatId: string | null = null
  ): BotItemWriteOutcome {
    const note = botItemWithdrawReason(reason)
    return this.transaction(() => {
      const item = this.requireItem(uid)
      // Ownership first; a closed item has no open question, so it refuses as one.
      if (actor.botId !== item.ownerBotId) {
        throw new BotItemError(
          'not_owner',
          `Item ${item.number} belongs to another bot. Read it, or ask its bot.`
        )
      }
      if (this.openAskOf(item) !== ask) {
        throw new BotItemError(
          'question_closed',
          `Item ${item.number}'s question ${botItemEventId(ask)} is no longer open (answered, replaced or closed). Nothing changed. Read it with \`orca bot item show ${item.number}\`.`
        )
      }
      this.writeStatus(uid, 'working', null, actor, now)
      const mail = mailsItemChat(item, actor)
      const itemChatClosed = closedChatId !== null && closedChatId === item.chatId
      const data = {
        from: item.status,
        to: 'working',
        cause: 'withdrawn',
        note,
        ask,
        // The chat checked rides along, so delivery can tell if the item has moved on since.
        ...(mail && itemChatClosed ? { itemChatClosed: true, closedChatId } : {})
      }
      return { uid, eventId: this.appendEvent(uid, 'status', actor, data, mail, now) }
    })
  }
}

/** A withdraw's reason as the item shows it: one plain sentence, up to the limit. */
export function botItemWithdrawReason(reason: string): string {
  const note = reason.trim()
  if (!note) {
    throw new BotItemError(
      'invalid_argument',
      'Withdrawing needs a reason: --reason "<what is true now>". Nothing changed.'
    )
  }
  if (/[\n\r\v\f\u0085\u2028\u2029]/.test(note) || note.length > BOT_ITEM_LIMITS.withdrawReason) {
    throw new BotItemError(
      'invalid_argument',
      `Keep the reason to one plain sentence about what is true now, up to ${BOT_ITEM_LIMITS.withdrawReason} characters, with no commands or output. Nothing changed.`
    )
  }
  return note
}
