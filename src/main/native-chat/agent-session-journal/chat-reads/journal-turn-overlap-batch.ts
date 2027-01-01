import { JOURNAL_CHAT_NEEDS_CONVERSION_MESSAGE } from '../journal-sql-failure'
import type { JournalSqlReaderPool } from '../journal-sql-reader-pool'

type Chat = { sessionId: string; openedAt: number | null }
type Batch = { chats: Chat[]; result: Promise<(boolean | null)[]> }

// Limit how many chats share a WAL snapshot and one reader admission.
const BATCH_SIZE = 16

export class JournalTurnOverlapBatch {
  private pending?: Batch

  constructor(private readonly readers: Pick<JournalSqlReaderPool, 'database'>) {}

  async read(sessionId: string, openedAt: number | null) {
    const batch = (this.pending ??= this.start())
    const index = batch.chats.push({ sessionId, openedAt }) - 1
    if (batch.chats.length === BATCH_SIZE) {
      this.pending = undefined
    }
    const ran = (await batch.result)[index]
    if (ran === null || ran === undefined) {
      throw new Error(JOURNAL_CHAT_NEEDS_CONVERSION_MESSAGE)
    }
    return { kind: 'turn-ran-since' as const, ran }
  }

  private start(): Batch {
    const chats: Chat[] = []
    const result = Promise.resolve().then(async () => {
      // Detach before dispatch so a later caller can never join an older snapshot.
      if (this.pending?.chats === chats) {
        this.pending = undefined
      }
      const response = await this.readers.database({ kind: 'turn-overlaps', chats })
      if (response.kind !== 'turn-overlaps') {
        throw new Error('journal reader returned no turn overlaps')
      }
      return response.ran
    })
    return { chats, result }
  }
}
