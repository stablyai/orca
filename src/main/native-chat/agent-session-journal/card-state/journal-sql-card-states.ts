import type { JournalSqlDatabase } from '../database/journal-sql-database'
import type { JournalCardStateRow, JournalCardStateWrite } from './journal-card-state'

// Writes share one lane of their own on the writer worker; reads use the reader pool.
const LANE = 'journal.card-state'

/** A chat's card edits, outside any chat's lane: never SQL on Electron main. */
export class JournalSqlCardStates {
  constructor(
    private readonly db: Pick<JournalSqlDatabase, 'readers' | 'serialize' | 'readOnly'>
  ) {}

  async read(sessionId: string, surfaceIds: readonly string[]): Promise<JournalCardStateRow[]> {
    const result = await this.db.readers.database({ kind: 'card-states', sessionId, surfaceIds })
    if (result.kind !== 'card-states') {
      throw new Error('journal reader returned no card states')
    }
    return result.rows
  }

  async write(write: Omit<JournalCardStateWrite, 'now'>): Promise<boolean> {
    if (this.db.readOnly) {
      return false
    }
    const saved = await this.db.serialize(LANE, (writer) =>
      writer.maintain({ kind: 'card-state-write', write: { ...write, now: Date.now() } })
    )
    return saved === true
  }
}
