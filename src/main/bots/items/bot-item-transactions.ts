import { stageItemReminders } from './bot-item-reminder-outbox'
import type { BotItemCommitted, ItemReminderScope } from '#shared/bots/items/bot-item-committed'
import { itemCommitSignal } from './bot-item-commit-signal'
// The item file's writes, one at a time: each one's transaction, the events it appends, and the waiting
// asks it worked out, kept only once it committed.
import type SyncDatabase from '../../sqlite/sync-database'
import type { BotItemActor } from '../../../shared/bots/items/bot-items'
import { botFailure, botFailureEnglish } from '../../../shared/bots/core/bot-failure-copy'
import { BotItemError } from './bot-item-error'
import { BOT_ITEM_OWNER_VIEWER, botItemAuthorViewer } from './bot-item-author'
import {
  hasKeptWaitingAsks,
  keepWaitingAsksQuietly,
  openQuestionsOf,
  waitingAskOf,
  type PendingWaitingAsk
} from './bot-item-waiting-ask-keep'
import type { BotItemRecord } from './bot-items-schema'

export class BotItemTransactions {
  /** The current write's first event, while one runs. */
  private action: number | null = null
  /** Non-null while a write runs: defers waiting-ask keeps until after commit so a keep never fails or blocks it. */
  private pendingAsks: PendingWaitingAsk[] | null = null
  private keeps: boolean | null = null

  reminderScope?: ItemReminderScope
  private pendingSignals: BotItemCommitted[] = []
  constructor(
    private readonly db: SyncDatabase,
    private readonly readOnly: boolean,
    /** Runs inside the transaction right before COMMIT, with the write's first event. */
    private readonly beforeCommit: (actionId: number | null) => void,
    private readonly committed?: (item: BotItemCommitted) => void
  ) {}

  run<T>(write: () => T): T {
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
      this.beforeCommit(this.action)
      stageItemReminders(this.db, this.reminderScope, this.pendingSignals)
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
  appendEvent(
    uid: string,
    kind: string,
    actor: BotItemActor,
    data: Record<string, unknown>,
    /** Owes the item's chat a mail until the host has stored it. */
    mail: boolean,
    now: number
  ): number {
    const result = this.db
      .prepare(
        `INSERT INTO item_events (item_uid, kind, actor, data, mail, action, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        uid,
        kind,
        JSON.stringify(actor),
        JSON.stringify(data),
        mail ? 'owed' : null,
        this.action ?? 0,
        now
      )
    const id = Number(result.lastInsertRowid)
    if (this.action === null) {
      this.action = id
      this.db.prepare('UPDATE item_events SET action = ? WHERE id = ?').run(id, id)
    }
    const row = this.db
      .prepare(
        `UPDATE items SET version = version + 1, last_event_id = ?,
           last_activity_at = CASE WHEN ? THEN ? ELSE last_activity_at END,
           updated_at = ?, others_last_event_id = CASE WHEN ? THEN ? ELSE others_last_event_id END
         WHERE uid = ? RETURNING owner_bot_id,chat_id`
      )
      // Automated Orca events and snooze/unsnooze never reset the stale clock; unseen tracks any non-owner event.
      .get(
        id,
        Number(actor.kind !== 'orca' && kind !== 'snoozed' && kind !== 'unsnoozed'),
        now,
        now,
        Number(botItemAuthorViewer(actor) !== BOT_ITEM_OWNER_VIEWER),
        id,
        uid
      )
    if ((this.committed || this.reminderScope) && actor.kind !== 'orca') {
      const signal = itemCommitSignal(row, uid, id, kind, data, now, actor)
      if (signal) {
        this.pendingSignals.push(signal)
      }
    }
    return id
  }

  /** The item's ask waiting on the owner, which can differ from its question (a later Needs you comment
   *  that asks nothing, or a move an answer made): the kept one while the events since it can't have
   *  changed it, else worked out from all its events. */
  waitingAsk(item: Pick<BotItemRecord, 'uid'>): number | null {
    return waitingAskOf(this.db, item.uid, this.keepsWaitingAsks(), this.pendingAsks)
  }

  /** The waiting ask's questions the owner has not answered yet. */
  openQuestions(item: Pick<BotItemRecord, 'uid'>): string[] {
    const ask = this.waitingAsk(item)
    return ask === null ? [] : openQuestionsOf(this.db, item.uid, ask)
  }

  /** This file keeps each item's waiting ask, and this build may write it. */
  private keepsWaitingAsks(): boolean {
    this.keeps ??= !this.readOnly && hasKeptWaitingAsks(this.db)
    return this.keeps
  }
}
