// A wish's few writes: made, a new version, and its end. Every other write on one fails
// (`BotItemTransactions.appendEvent`), and whoever calls `end` has checked who decides.
import type SyncDatabase from '../../sqlite/sync-database'
import type { BotRequestAsker } from '#shared/bots/access/bot-acts-for'
import type { BotItemWishText } from '#shared/bots/items/bot-item-wish'
import { isOpenBotItemStatus, type BotItemActor } from '#shared/bots/items/bot-items'
import { BotItemError } from './bot-item-error'
import {
  assertBotItemText,
  type BotItemBotActor,
  type BotItemWriteOutcome
} from './bot-items-input'
import type { BotItemsEdits } from './bot-items-edits'
import type { BotItemSource, BotItemWish } from './bot-items-schema'
import type { BotItemsTables } from './bot-items-tables'
import type { BotItemSteps } from './bot-item-steps'
import type { BotItemTransactions } from './bot-item-transactions'

export type BotItemWishInput = {
  /** The chat where the person asked: the answer goes back there. */
  chatId: string
  source: BotItemSource
  title: string
  wish: Omit<BotItemWish, 'decided' | 'reworded'>
  /** Whose work it is, so the turn the answer starts counts as theirs. */
  workIsFor: readonly BotRequestAsker[]
}

export type BotItemWishEnd = 'yes' | 'no' | 'saved' | 'gone'

export class BotItemWishes {
  constructor(
    private readonly db: SyncDatabase,
    private readonly tables: Pick<BotItemsTables, 'requireItem'>,
    private readonly transactions: Pick<BotItemTransactions, 'appendEvent' | 'run'>,
    private readonly steps: Pick<BotItemSteps, 'writeStatus'>,
    private readonly edits: Pick<BotItemsEdits, 'insertItem'>
  ) {}

  make(
    { wish, workIsFor, ...input }: BotItemWishInput,
    actor: BotItemBotActor,
    now = Date.now()
  ): BotItemWriteOutcome {
    assertBotItemText('title', input.title)
    assertBotItemText('description', JSON.stringify(wish.edits))
    return this.transactions.run(() => {
      const same = this.db
        .prepare(
          `SELECT uid FROM items WHERE owner_bot_id = ? AND status NOT IN ('done', 'canceled')
             AND json_extract(wish, '$.askedBy') = ? AND json_extract(wish, '$.file') = ?
             AND json_extract(wish, '$.edits') = ?`
        )
        .get(actor.botId, wish.askedBy, wish.file, JSON.stringify(wish.edits))
      if (same) {
        return { uid: String(same.uid), eventId: null, unchanged: true }
      }
      return this.edits.insertItem(
        { ...input, ownerBotId: actor.botId, links: [], status: 'needs_you', workIsFor, wish },
        actor,
        now
      )
    }, true)
  }

  /** The bot's new wording of the same wish: it needs its own yes. */
  revise(
    uid: string,
    { title, ...change }: Pick<BotItemWish, 'edits' | 'why'> & { title: string },
    actor: BotItemBotActor,
    now = Date.now()
  ): BotItemWriteOutcome {
    assertBotItemText('title', title)
    assertBotItemText('description', JSON.stringify(change.edits))
    return this.transactions.run(() => {
      const { item, wish } = this.requireOpen(uid)
      if (item.ownerBotId !== actor.botId) {
        throw new BotItemError('not_found', `No item ${item.number}.`)
      }
      this.db
        .prepare('UPDATE items SET title = ?, wish = ? WHERE uid = ?')
        .run(title, JSON.stringify({ ...wish, ...change, reworded: true }), uid)
      this.steps.writeStatus(uid, 'needs_you', null, actor, now)
      const moved = { from: item.status, to: 'needs_you' }
      return {
        uid,
        eventId: this.transactions.appendEvent(uid, 'status', actor, moved, false, now)
      }
    }, true)
  }

  /** Closes it as it was decided: `wish` is the version pressed, whatever came since. */
  end(
    uid: string,
    wish: BotItemWish,
    how: BotItemWishEnd,
    text: BotItemWishText | null,
    actor: BotItemActor,
    now = Date.now()
  ): BotItemWriteOutcome {
    return this.transactions.run(() => {
      const { item } = this.requireOpen(uid)
      const pressed = how === 'yes' || how === 'no'
      const to = how === 'yes' || how === 'saved' ? 'done' : 'canceled'
      this.db
        .prepare('UPDATE items SET wish = ? WHERE uid = ?')
        .run(
          JSON.stringify(pressed ? { ...wish, decided: { yes: how === 'yes', by: actor } } : wish),
          uid
        )
      this.steps.writeStatus(uid, to, null, actor, now)
      const data = { from: item.status, to, wish: how, ...(text ? { text } : {}) }
      return { uid, eventId: this.transactions.appendEvent(uid, 'status', actor, data, true, now) }
    }, true)
  }

  /** The text as it was at the press; a line forgotten since can still be read here. */
  text(uid: string): BotItemWishText | null {
    const row = this.db
      .prepare(
        `SELECT json_extract(data, '$.text.before') AS before, json_extract(data, '$.text.after') AS after
         FROM item_events WHERE item_uid = ? AND kind = 'status' ORDER BY id DESC LIMIT 1`
      )
      .get(uid)
    return typeof row?.before === 'string' && typeof row.after === 'string'
      ? { before: row.before, after: row.after }
      : null
  }

  private requireOpen(uid: string) {
    const item = this.tables.requireItem(uid)
    if (!item.wish) {
      throw new BotItemError('not_found', `No item ${item.number}.`)
    }
    if (!isOpenBotItemStatus(item.status)) {
      throw new BotItemError('item_closed', botWishClosedWords(item.wish))
    }
    return { item, wish: item.wish }
  }
}

export function botWishClosedWords({ decided }: BotItemWish): string {
  if (!decided) {
    return 'This is already closed.'
  }
  const who = (decided.by.kind === 'owner' && decided.by.person?.name) || 'The owner'
  return `${who} ${decided.yes ? 'already approved this' : 'already said no'}.`
}
