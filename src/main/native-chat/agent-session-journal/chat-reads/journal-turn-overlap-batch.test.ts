import { expect, it } from 'vitest'
import Database from '../../../sqlite/sync-database'
import { runJournalTransaction } from '../database/journal-database'
import { writeJournalDomainCurrentItem } from '../items/journal-domain-current-item'
import { migrateJournalDomainSchema } from '../database/journal-domain-schema'
import { readJournalSqlDatabase } from './journal-sql-database-read'
import { JournalTurnOverlapBatch } from './journal-turn-overlap-batch'

it('keeps concurrent writer evidence with its chat, cutoff and epoch', async () => {
  const db = new Database(':memory:')
  try {
    migrateJournalDomainSchema(db)
    db.exec(`INSERT INTO journal_chat_state(session_id,workspace_id,epoch,last_sequence,highest_fence)
      VALUES('reader','workspace','one',0,1),('writer','workspace','one',1,1)`)
    runJournalTransaction(db, () => {
      writeJournalDomainCurrentItem(
        db,
        { sessionId: 'writer', epoch: 'one' },
        {
          ownerFence: 1,
          hidden: false,
          item: {
            itemId: 'turn',
            sequence: 1,
            revision: 1,
            observedAt: 100,
            turnScope: { kind: 'thread' },
            body: { kind: 'turn', turnId: 't', state: 'completed', completedAt: 100 }
          }
        }
      )
    })
    const captured = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const overlaps = new JournalTurnOverlapBatch({
      database: async (operation) => {
        const snapshot = readJournalSqlDatabase(db, operation)
        captured.resolve()
        await release.promise
        return snapshot
      }
    })
    const reads = [
      overlaps.read('reader', 100),
      overlaps.read('writer', 100),
      overlaps.read('writer', 101)
    ]
    await captured.promise
    db.exec("UPDATE journal_chat_state SET epoch='two' WHERE session_id='writer'")
    reads.push(overlaps.read('writer', 100))
    release.resolve()
    expect((await Promise.all(reads)).map(({ ran }) => ran)).toEqual([false, true, false, false])
  } finally {
    db.close()
  }
})
