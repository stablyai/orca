// The Slack posts this file's Needs you questions owe: planned as each write commits, then read, acknowledged
// and retired by the drain. A file without the intents table owes none.
import type SyncDatabase from '../../sqlite/sync-database'
import {
  readDirtySlackIntentsPage,
  readOpenSlackIntents,
  retireSlackIntents
} from './bot-item-slack-drain-sql'
import {
  ackSlackIntent,
  hasItemSlackIntentsTable,
  readDirtySlackIntents,
  readItemSlackIntents,
  reconcileSlackIntents,
  retireBotSlackIntents,
  setSlackIntentCard,
  syncSlackIntentsForAction
} from './bot-item-slack-intents'
import type { BotItemTransactions } from './bot-item-transactions'

export class BotItemSlackIntentQueue {
  private tableFound: boolean | null = null

  constructor(
    private readonly db: SyncDatabase,
    private readonly readOnly: boolean,
    private readonly transactions: Pick<BotItemTransactions, 'run'>
  ) {}

  private hasTable = (): boolean => (this.tableFound ??= hasItemSlackIntentsTable(this.db))

  /** Inside the write's own transaction, so an intent never outlives a write that rolled back. */
  planForAction(actionId: number | null): void {
    if (actionId !== null && this.hasTable()) {
      syncSlackIntentsForAction(this.db, actionId)
    }
  }

  dirty = (limit = 100) => (this.hasTable() ? readDirtySlackIntents(this.db, limit) : [])
  /** Nothing while read-only: what is sent couldn't be noted, so it would be sent again and again. */
  dirtyPage = (accountId: string, hostId: string, afterUid = '', afterCycle = 0, limit = 100) =>
    !this.readOnly && this.hasTable()
      ? readDirtySlackIntentsPage(this.db, accountId, hostId, afterUid, afterCycle, limit)
      : []
  open = (limit = 200, afterUid = '', afterCycle = 0) =>
    this.hasTable() ? readOpenSlackIntents(this.db, limit, afterUid, afterCycle) : []
  forItem = (uid: string) => (this.hasTable() ? readItemSlackIntents(this.db, uid) : [])
  ack = (uid: string, cycle: number, revision: number) =>
    !this.readOnly &&
    this.hasTable() &&
    this.transactions.run(() => ackSlackIntent(this.db, uid, cycle, revision))
  setCard = (uid: string, cycle: number, card: string) =>
    !this.readOnly &&
    this.hasTable() &&
    this.transactions.run(() => setSlackIntentCard(this.db, uid, cycle, card))
  retire = (
    target: Parameters<typeof retireSlackIntents>[1],
    reason?: Parameters<typeof retireSlackIntents>[2],
    now = Date.now()
  ) =>
    !this.readOnly && this.hasTable()
      ? this.transactions.run(() => retireSlackIntents(this.db, target, reason, now))
      : 0
  reconcile = (now = Date.now()) =>
    !this.readOnly && this.hasTable()
      ? this.transactions.run(() => reconcileSlackIntents(this.db, now))
      : { reconciledEvents: 0, retiredStale: 0 }

  /** Inside the caller's transaction, once the deleted bot's items are closed. */
  retireBot(botId: string, now: number): void {
    if (this.hasTable()) {
      reconcileSlackIntents(this.db, now)
      retireBotSlackIntents(this.db, botId, 'canceled', now)
    }
  }
}
