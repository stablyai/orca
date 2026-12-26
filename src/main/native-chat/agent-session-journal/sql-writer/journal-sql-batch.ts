import type Database from '../../../sqlite/sync-database'
import { storageCapacityErrorCode } from '../../../../shared/errors/storage-capacity-error'
import {
  isSqliteDriverError,
  isTransientSqliteContention
} from '../../../sqlite/sqlite-read-failure'
import { settleJournalLazyOutputs } from '../output/journal-stored-output'

/** Counted from a lock's first refused BEGIN; the last try can add one busy timeout. */
const LOCK_WAIT_MS = 25_000
const LOCK_RETRY_MS = 50

export type JournalSqlBatchOutcome<Value> =
  | { committed: true; value: Value }
  | { committed: false; error: unknown }

export type JournalSqlBatchResult<Value> = {
  outcomes: JournalSqlBatchOutcome<Value>[]
}

export class JournalSqlBatchError extends Error {
  override readonly name = 'JournalSqlBatchError'

  constructor(
    readonly outcome: 'not-dispatched' | 'rolled-back' | 'indeterminate',
    cause: unknown,
    readonly rollback?: unknown
  ) {
    super(batchFailureMessage(cause), { cause })
  }
}

// The worker transport keeps only the message, so carry the cause's text in it.
function batchFailureMessage(cause: unknown): string {
  if (cause instanceof JournalSqlBatchError) {
    return cause.message
  }
  return cause instanceof Error
    ? `journal SQL batch failed: ${cause.message}`
    : 'journal SQL batch failed'
}

/** The worker passes a fixed drain boundary; callbacks and decoded state end with each SAVEPOINT. */
export class JournalSqlBatch {
  private failure: unknown
  /** Shared by every batch the same lock refuses, so a stuck lock costs one wait, not one each. */
  private lockWaitUntil: number | undefined

  constructor(
    private readonly db: Database.Database,
    private readonly checkpoint?: {
      afterCommit(): void
    }
  ) {}

  get fault(): unknown {
    return this.failure
  }

  /** Until a BEGIN succeeds, each batch gets a single try, so a close never sits out the wait. */
  endLockWaits(): void {
    this.lockWaitUntil = 0
  }

  /** Only BEGIN may be retried: nothing is written before it. */
  private async begin(waitsForLock: boolean): Promise<void> {
    const startedAt = performance.now()
    while (true) {
      try {
        this.db.exec('BEGIN IMMEDIATE')
        this.lockWaitUntil = undefined
        return
      } catch (error) {
        if (!waitsForLock || !isTransientSqliteContention(error)) {
          throw error
        }
        this.lockWaitUntil ??= startedAt + LOCK_WAIT_MS
        await new Promise((resolve) => setTimeout(resolve, LOCK_RETRY_MS))
        if (performance.now() >= this.lockWaitUntil) {
          throw error
        }
      }
    }
  }

  /** Commands may await only microtasks: the worker owns the connection while one is open. */
  async run<Command, Value>(
    commands: readonly Command[],
    apply: (command: Command) => Value | Promise<Value>,
    durability: 'normal' | 'full' | 'retirement' = 'normal',
    waitsForLock = false
  ): Promise<JournalSqlBatchResult<Value>> {
    if (this.failure) {
      throw new JournalSqlBatchError('not-dispatched', this.failure)
    }
    const outcomes: JournalSqlBatchOutcome<Value>[] = []
    if (commands.length === 0) {
      return { outcomes }
    }
    const drain = commands.slice()
    const pragmas =
      durability === 'retirement'
        ? ['synchronous', 'busy_timeout', 'fullfsync', 'checkpoint_fullfsync'].map(
            (name) => [name, this.db.pragma(name, { simple: true })] as const
          )
        : []
    let began = false
    let committing = false
    let failed: JournalSqlBatchError | undefined
    try {
      if (durability !== 'normal') {
        this.db.pragma('synchronous=FULL')
        if (durability === 'retirement') {
          this.db.pragma('busy_timeout=0')
          this.db.pragma('fullfsync=ON')
          this.db.pragma('checkpoint_fullfsync=ON')
        }
      }
      await this.begin(waitsForLock)
      began = true
      for (const command of drain) {
        this.db.exec('SAVEPOINT journal_command')
        try {
          const value = await apply(command)
          // Restored from this command's state: a later write in the batch may bump its revision.
          settleJournalLazyOutputs(value)
          this.db.exec('RELEASE journal_command')
          outcomes.push({ committed: true, value })
        } catch (error) {
          // An error such as SQLITE_FULL can roll back the whole transaction, SAVEPOINT included.
          if (!this.db.isTransaction) {
            throw error
          }
          // Failure here escapes to the outer rollback; no earlier success is then acknowledged.
          this.db.exec('ROLLBACK TO journal_command; RELEASE journal_command')
          outcomes.push({ committed: false, error })
        }
      }
      committing = true
      this.db.exec('COMMIT')
    } catch (cause) {
      let rollback: unknown
      let rolledBack = !this.db.isTransaction && storageCapacityErrorCode(cause) === 'SQLITE_FULL'
      if (this.db.isTransaction) {
        try {
          this.db.exec('ROLLBACK')
          rolledBack = true
        } catch (error) {
          rollback = error
        }
      }
      // A COMMIT is settled only when SQLite itself rejected it and the rollback is confirmed.
      const indeterminate = rollback || (committing && !(rolledBack && isSqliteDriverError(cause)))
      failed = new JournalSqlBatchError(
        indeterminate ? 'indeterminate' : began ? 'rolled-back' : 'not-dispatched',
        cause,
        rollback
      )
      if (indeterminate) {
        this.failure = failed
      }
    } finally {
      if (durability !== 'normal' && !this.db.isTransaction) {
        try {
          if (durability === 'retirement') {
            for (const [name, value] of pragmas) {
              this.db.pragma(`${name}=${Number(value)}`)
            }
          } else {
            this.db.pragma('synchronous=NORMAL')
          }
        } catch (cause) {
          failed ??= new JournalSqlBatchError('indeterminate', cause)
          this.failure = failed
        }
      }
      this.checkpoint?.afterCommit()
    }
    if (failed) {
      throw failed
    }
    return { outcomes }
  }
}
