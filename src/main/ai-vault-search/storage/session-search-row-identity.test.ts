import { afterEach, beforeEach, expect, it } from 'vitest'
import type SyncDatabase from '../../sqlite/sync-database'
import type { SqliteRow } from '../../sqlite/sqlite-statement'
import { deleteExpiredSearchFiles } from './session-search-retention-delete'
import {
  openSessionSearchIndexFile,
  syntheticCandidate,
  syntheticSession,
  userMessages,
  type SessionSearchIndexFile
} from './session-search-index-test-fixture'
import { SessionSearchStore } from './session-search-store'

let index: SessionSearchIndexFile
let store: SessionSearchStore
let errors: unknown[]

beforeEach(async () => {
  index = await openSessionSearchIndexFile('ss-row-identity')
  errors = []
  store = new SessionSearchStore(index.path, (error) => errors.push(error))
})

afterEach(async () => {
  store.close()
  await index.close()
})

const OLD_MTIME = 1_000
const LIVE_MTIME = 1_000_000
const LIVE_PATH = '/live.jsonl'

function countColumn(row: SqliteRow | undefined): number {
  const n = row?.n
  if (typeof n !== 'number') {
    throw new Error(`expected a numeric count column, got ${String(n)}`)
  }
  return n
}

function count(db: SyncDatabase, table: string): number {
  return countColumn(db.prepare(`SELECT count(*) AS n FROM ${table}`).get())
}

function matches(db: SyncDatabase, term: string): number {
  return countColumn(
    db
      .prepare(
        `SELECT count(*) AS n FROM messages_fts JOIN messages m ON m.id = messages_fts.rowid
         JOIN sessions s ON s.id = m.session_row_id WHERE messages_fts MATCH ?`
      )
      .get(term)
  )
}

function indexFile(path: string, mtimeMs: number, text: string, rows: number): void {
  const write = store.beginWrite(syntheticCandidate({ path, mtimeMs }), 'replace', 0)!
  for (const message of userMessages(text, rows)) {
    write.add(message)
  }
  expect(write.commit({ session: syntheticSession(), byteOffset: 50, incomplete: false })).toBe(
    true
  )
}

it('never hands a live session the rows of a purged one', async () => {
  // Seed multi-batch expiry plus a live file with a cursor but no session row.
  indexFile('/old-a.jsonl', OLD_MTIME, 'purgedneedle', 400)
  indexFile('/old-b.jsonl', OLD_MTIME, 'purgedneedle', 400)
  const live = syntheticCandidate({ path: LIVE_PATH, mtimeMs: LIVE_MTIME })
  const opening = store.beginWrite(live, 'replace', 0)!
  opening.add(userMessages('excluded', 1)[0]!)
  expect(opening.commit({ session: null, byteOffset: 50, incomplete: false })).toBe(true)

  let appended = false
  await deleteExpiredSearchFiles(
    index.db,
    LIVE_MTIME,
    () => false,
    async () => {
      // Write after expired sessions are detached, while their orphaned messages still hold the old IDs.
      // A whole read allocates the session row; an append onto a sessionless cursor would defer to one.
      if (appended || count(index.db, 'sessions') > 0) {
        return
      }
      appended = true
      const write = store.beginWrite(live, 'replace', 0)!
      for (const message of userMessages('liveneedle', 2)) {
        write.add(message)
      }
      expect(
        write.commit({ session: syntheticSession(), byteOffset: 120, incomplete: false })
      ).toBe(true)
    }
  )

  expect(appended).toBe(true)
  // Reusing a freed ID would attach unreclaimed messages to the live session.
  expect(matches(index.db, 'purgedneedle')).toBe(0)
  expect(matches(index.db, 'liveneedle')).toBe(2)
  expect(count(index.db, 'messages')).toBe(2)
  expect(errors).toEqual([])
})
