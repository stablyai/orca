import { afterEach, expect, it, vi } from 'vitest'
import Database from '../../../sqlite/sync-database'
import { migrateJournalDomainSchema } from '../journal-domain-schema'
import { JOURNAL_DOMAIN_SCHEMA_001 } from './journal-domain-schema-001'
import { startJournalDeferredIndexes } from './journal-deferred-indexes'

const hasIndex = (db: Database.Database, name = 'journal_queue_agent_cards_v2') =>
  db.prepare(`SELECT 1 FROM sqlite_master WHERE type='index' AND name=?`).get(name) !== undefined

afterEach(() => {
  vi.useRealTimers()
})

// #53792 / #57489: deferred builds never run on open or on startup requests; they build one per idle turn.
it('builds deferred indexes incrementally after startup, when the writer is idle', () => {
  vi.useFakeTimers()
  const db = new Database(':memory:')
  let busy = true
  try {
    // Seed an upgraded v2 DB lacking post-v1.4.274 additive indexes.
    db.exec(JOURNAL_DOMAIN_SCHEMA_001)
    db.pragma('user_version = 2')
    migrateJournalDomainSchema(db)
    expect(hasIndex(db, 'journal_items_producer_ordinal')).toBe(false)
    expect(hasIndex(db, 'journal_submission_queued_card_settled')).toBe(false)
    expect(hasIndex(db, 'journal_queue_consumed_as')).toBe(false)
    expect(hasIndex(db, 'journal_submission_accepted_fence')).toBe(false)

    let afterBuilds = 0
    const stop = startJournalDeferredIndexes(
      db,
      () => busy,
      undefined,
      () => {
        afterBuilds += 1
      }
    )
    vi.advanceTimersByTime(29_999)
    expect(hasIndex(db)).toBe(false)
    vi.advanceTimersByTime(1)
    expect(hasIndex(db)).toBe(false)
    busy = false
    vi.advanceTimersByTime(60_000)
    expect(hasIndex(db, 'journal_queue_agent_cards_v2')).toBe(true)
    expect(hasIndex(db, 'journal_items_producer_ordinal')).toBe(false)
    expect(afterBuilds).toBe(1)
    vi.advanceTimersByTime(10_000)
    expect(hasIndex(db, 'journal_items_producer_ordinal')).toBe(true)
    expect(hasIndex(db, 'journal_submission_queued_card_settled')).toBe(true)
    expect(hasIndex(db, 'journal_queue_consumed_as')).toBe(true)
    expect(hasIndex(db, 'journal_submission_accepted_fence')).toBe(true)
    expect(hasIndex(db, 'journal_submission_unsettled_handed_over')).toBe(true)
    expect(hasIndex(db, 'journal_items_prediction_denied_status')).toBe(true)
    expect(hasIndex(db, 'journal_items_usage_limit_status')).toBe(false)
    expect(hasIndex(db, 'journal_items_turn_work_position')).toBe(false)
    expect(hasIndex(db, 'journal_queue_order_v2')).toBe(true)
    expect(hasIndex(db, 'journal_queue_returned_commands_v2')).toBe(true)
    expect(afterBuilds).toBe(9)
    stop()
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
