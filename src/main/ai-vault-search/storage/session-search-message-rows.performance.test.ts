import { expect, it } from 'vitest'
import type SyncDatabase from '../../sqlite/sync-database'
import { openSessionSearchIndexFile, userMessages } from './session-search-index-test-fixture'
import { deleteSearchMessages, insertSearchMessages } from './session-search-message-rows'
import { SessionSearchStore } from './session-search-store'

function segments(db: SyncDatabase): number {
  return Number(db.prepare('SELECT COUNT(DISTINCT segid) AS n FROM messages_fts_idx').get()!.n)
}

// #60825: interleaving messages and FTS writes made FTS5 write one segment per message.
it('writes one FTS segment for a small transaction, not one per message inserted or deleted', async () => {
  const index = await openSessionSearchIndexFile('ss-message-segments')
  const store = new SessionSearchStore(index.path)
  const db = store.connection
  try {
    db.exec('BEGIN')
    insertSearchMessages(db, 1, userMessages('segment needle', 6))
    db.exec('COMMIT')
    expect(segments(db)).toBe(1)
    db.exec('BEGIN')
    expect(deleteSearchMessages(db, 1, 5)).toBe(5)
    db.exec('COMMIT')
    expect(segments(db)).toBe(2)
  } finally {
    store.close()
    await index.close()
  }
})
