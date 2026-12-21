import { stageItemReminders } from './bot-item-reminder-outbox'
import type { BotItemCommitted, ItemReminderScope } from '../../shared/bots/bot-item-committed'
import type SyncDatabase from '../sqlite/sync-database'
import { botFailure, botFailureEnglish } from '../../shared/bots/bot-failure-copy'
import { BotItemError } from './bot-item-error'
import { keepWaitingAsksQuietly, type PendingWaitingAsk } from './bot-item-waiting-ask-keep'
export class BotItemsTransaction {
  /** The current write's first event, while one runs. */
  protected action: number | null = null
  /** Non-null while a write runs: defers waiting-ask keeps until after commit so a keep never fails or blocks it. */
  protected pendingAsks: PendingWaitingAsk[] | null = null
  reminderScope?: ItemReminderScope
  protected pendingSignals: BotItemCommitted[] = []

  constructor(
    protected readonly db: SyncDatabase,
    /** A newer Orca changed this file in a way this one can't follow: reads only. */
    readonly readOnly: boolean,
    protected readonly canMutateSchema: boolean = !readOnly,
    protected readonly committed?: (item: BotItemCommitted) => void
  ) {}

  protected beforeActionCommit(_actionId: number | null): void {}

  protected transaction<T>(write: () => T): T {
    if (this.readOnly) {
      const failure = botFailure('itemsReadOnly')
      throw new BotItemError('items_read_only', botFailureEnglish(failure), {
        botFailure: failure
      })
    }
    const pending: PendingWaitingAsk[] = []
    this.db.exec('BEGIN IMMEDIATE')
    this.action = null
    this.pendingAsks = pending
    let result: T
    let signals: BotItemCommitted[]
    try {
      result = write()
      this.beforeActionCommit(this.action)
      stageItemReminders(
        this.db,
        this.canMutateSchema ? this.reminderScope : undefined,
        this.pendingSignals
      )
      this.db.exec('COMMIT')
      signals = this.pendingSignals
    } catch (error) {
      if (this.db.isTransaction) {
        this.db.exec('ROLLBACK')
      }
      throw error
    } finally {
      this.action = null
      this.pendingAsks = null
      this.pendingSignals = []
    }
    keepWaitingAsksQuietly(this.db, pending)
    for (const signal of signals) {
      this.committed?.(signal)
    }
    return result
  }
}
