import type Database from '../../sqlite/sync-database'
import { JOURNAL_ASYNC_QUESTION_INDEXES } from './database/journal-async-question-index'
import { JOURNAL_PRODUCER_ORDINAL_INDEX } from './database/journal-producer-ordinal-index'
import { JOURNAL_ENDED_TURN_COUNTS_SCHEMA } from './database/journal-ended-turn-counts'
import { runJournalTransaction } from './database/journal-database'
import { JOURNAL_WORKER_TURN_RECOVERY_SCHEMA } from './journal-sql-worker-turn-recovery'

/** Schema only the journal SQL writer creates, off the main thread; its temp triggers live on this connection. */
export function prepareJournalWriterSchema(db: Database.Database): void {
  db.exec(
    `${JOURNAL_ASYNC_QUESTION_INDEXES};${JOURNAL_PRODUCER_ORDINAL_INDEX};${JOURNAL_WORKER_TURN_RECOVERY_SCHEMA}`
  )
  runJournalTransaction(db, (writer) => writer.exec(JOURNAL_ENDED_TURN_COUNTS_SCHEMA))
}
