import { afterEach, expect, it, vi } from 'vitest'
import Database from '../../../sqlite/sync-database'
import { migrateJournalDomainSchema } from '../journal-domain-schema'
import { startJournalDeferredIndexes } from './journal-deferred-indexes'

const hasIndex = (db: Database.Database) =>
  db.prepare(`SELECT 1 FROM sqlite_master WHERE name='journal_queue_agent_cards'`).get() !==
  undefined

afterEach(() => {
  vi.useRealTimers()
})

// #53792: the build never runs on open or on the startup requests; it waits for an idle writer.
it('builds the queue agent-card index only after startup, when the writer is idle', () => {
  vi.useFakeTimers()
  const db = new Database(':memory:')
  let busy = true
  try {
    migrateJournalDomainSchema(db)
    startJournalDeferredIndexes(db, () => busy)
    vi.advanceTimersByTime(29_999)
    expect(hasIndex(db)).toBe(false)
    vi.advanceTimersByTime(1)
    expect(hasIndex(db)).toBe(false)
    busy = false
    vi.advanceTimersByTime(60_000)
    expect(hasIndex(db)).toBe(true)
  } finally {
    db.close()
  }
})

it('does not retry a failed build', () => {
  vi.useFakeTimers()
  const db = new Database(':memory:')
  try {
    startJournalDeferredIndexes(db, () => false)
    vi.advanceTimersByTime(30_000)
    migrateJournalDomainSchema(db)
    vi.advanceTimersByTime(10 * 60_000)
    expect(hasIndex(db)).toBe(false)
  } finally {
    db.close()
  }
})
