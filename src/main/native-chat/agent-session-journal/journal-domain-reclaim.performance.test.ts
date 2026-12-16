import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type Database from '../../sqlite/sync-database'
import { openJournalDomainDatabase } from './database/journal-domain-database'
import { runJournalTransaction } from './database/journal-database'
import { reclaimJournalDomainPage } from './journal-domain-page-reclaim'

const directories: string[] = []
afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

function withFilledJournal(run: (db: Database.Database) => void): void {
  const directory = mkdtempSync(join(tmpdir(), 'journal-reclaim-perf-'))
  directories.push(directory)
  const { db } = openJournalDomainDatabase(join(directory, 'journal.db'))
  try {
    db.pragma('wal_autocheckpoint = 0')
    db.exec('CREATE TABLE filler(id INTEGER PRIMARY KEY, body BLOB)')
    const insert = db.prepare('INSERT INTO filler(id, body) VALUES(?, zeroblob(3000))')
    runJournalTransaction(db, () => {
      for (let id = 0; id < 4000; id++) {
        insert.run(id)
      }
    })
    run(db)
  } finally {
    db.close()
  }
}

const pragma = (db: Database.Database, name: string) => Number(db.pragma(name, { simple: true }))
const frames = (db: Database.Database) => {
  const log = Number(db.prepare('PRAGMA wal_checkpoint(PASSIVE)').get()?.log)
  db.pragma('wal_checkpoint(TRUNCATE)')
  return log
}
const reclaim = (db: Database.Database) => {
  let commits = 0
  let more = true
  while (more) {
    const result = runJournalTransaction(db, reclaimJournalDomainPage)
    more = result.kind === 'page-reclaim' && result.more
    commits++
  }
  return commits
}
// Every Nth row frees pages all through the file, so returning them moves live pages.
const remove = (db: Database.Database, every: number) =>
  runJournalTransaction(db, () => db.prepare('DELETE FROM filler WHERE id % ? = 0').run(every))

// Guards #65969: reclaim kept the freelist at 0, moving live pages SQLite would have reused.
it('leaves a small freelist for reuse and returns only what exceeds 5% of the file', () => {
  withFilledJournal((db) => {
    remove(db, 40)
    frames(db)
    const small = pragma(db, 'freelist_count')
    expect(small).toBeGreaterThan(0)
    expect(small).toBeLessThan(pragma(db, 'page_count') * 0.05)
    expect(reclaim(db)).toBe(1)
    expect(frames(db)).toBe(0)
    expect(pragma(db, 'freelist_count')).toBe(small)

    remove(db, 2)
    frames(db)
    const before = pragma(db, 'page_count')
    reclaim(db)
    const after = pragma(db, 'page_count')
    expect(pragma(db, 'freelist_count')).toBeGreaterThanOrEqual(Math.floor(after * 0.05))
    expect(pragma(db, 'freelist_count')).toBeLessThanOrEqual(Math.floor(before * 0.05))
  })
})

// #71313: PR #66093 ran up to 256 incremental_vacuum(1) calls inside one writer commit.
// That commit is one WAL snapshot, and a checkpoint skips frames past its page count.
// A frozen clock makes the old 4 ms cap admit the whole batch, so restoring the loop
// shrinks the file by hundreds of pages instead of one vacuum step.
it('reclaims one page in the writer commit', () => {
  withFilledJournal((db) => {
    remove(db, 2)
    frames(db)
    const pagesBefore = pragma(db, 'page_count')
    const freeBefore = pragma(db, 'freelist_count')
    expect(freeBefore).toBeGreaterThan(Math.floor(pagesBefore * 0.05) + 4)
    const now = performance.now()
    vi.spyOn(performance, 'now').mockReturnValue(now)
    let result: ReturnType<typeof reclaimJournalDomainPage>
    try {
      result = runJournalTransaction(db, reclaimJournalDomainPage)
    } finally {
      vi.restoreAllMocks()
    }
    const shrunk = pagesBefore - pragma(db, 'page_count')
    expect(result).toEqual({ kind: 'page-reclaim', more: true })
    expect(shrunk).toBeGreaterThanOrEqual(1)
    expect(shrunk).toBeLessThanOrEqual(2)
  })
})
