// Fleet-scale stall fix (#51983): replacePRCheckContexts previously deleted and re-inserted every check context
// for a PR head when a single check changed, churning millions of rowids and WAL frames in the 24 GB DB.
// Guards diff-only writes when prior contexts are provided.
import { afterEach, describe, expect, it } from 'vitest'
import SyncDatabase from '../../sqlite/sync-database'
import type { PRCheckContextState } from './pr-check-occurrence'
import { readPRCheckContexts, replacePRCheckContexts } from './pr-check-event-tables'
import { ensurePRWatchTables } from './pr-watch-tables'

function makeContext(
  i: number,
  state: PRCheckContextState['lastState'] = 'pending'
): PRCheckContextState {
  return {
    context: `ci/job-${i}`,
    lastState: state,
    lastRunId: `run-${i}`,
    pendingSeen: state === 'pending'
  }
}

describe('replacePRCheckContexts performance contract', () => {
  const dbs: SyncDatabase[] = []
  afterEach(() => dbs.splice(0).forEach((db) => db.close()))

  it('writes only changed/added/removed contexts instead of rewriting all rows on a 1-check update', () => {
    const db = new SyncDatabase(':memory:')
    dbs.push(db)
    ensurePRWatchTables(db)

    const prKey = 'github.com/stablyai/orca#50481'
    const headSha = 'a'.repeat(40)
    const initial = Array.from({ length: 50 }, (_, i) => makeContext(i, 'pending'))
    replacePRCheckContexts(db, prKey, headSha, initial)

    const rowidBefore = Number(
      db.prepare('SELECT MAX(rowid) AS m FROM pr_check_contexts').get()?.m ?? 0
    )
    const totalBefore = Number(db.prepare('SELECT total_changes() AS c').get()?.c ?? 0)

    // Unchanged poll writes 0 rows.
    const prior1 = readPRCheckContexts(db, prKey, headSha)
    replacePRCheckContexts(db, prKey, headSha, initial, prior1)
    const totalAfterNoop = Number(db.prepare('SELECT total_changes() AS c').get()?.c ?? 0)
    expect(totalAfterNoop - totalBefore).toBe(0)

    // Updating 1 of 50 contexts executes 1 in-place upsert and burns 0 new rowids.
    const oneChanged = initial.map((row, idx) =>
      idx === 10 ? { ...row, lastState: 'passed' as const } : row
    )
    replacePRCheckContexts(db, prKey, headSha, oneChanged, prior1)
    const totalAfterOne = Number(db.prepare('SELECT total_changes() AS c').get()?.c ?? 0)
    const rowidAfterOne = Number(
      db.prepare('SELECT MAX(rowid) AS m FROM pr_check_contexts').get()?.m ?? 0
    )
    expect(totalAfterOne - totalAfterNoop).toBe(1)
    expect(rowidAfterOne).toBe(rowidBefore)

    // Removing 1 context, updating 1, and adding 1 executes exactly 3 row changes and preserves truth.
    const prior2 = readPRCheckContexts(db, prKey, headSha)
    const mixed = [
      ...oneChanged
        .slice(1)
        .map((row) =>
          row.context === 'ci/job-20' ? { ...row, lastState: 'failed' as const } : row
        ),
      makeContext(50, 'passed')
    ]
    replacePRCheckContexts(db, prKey, headSha, mixed, prior2)
    const totalAfterMixed = Number(db.prepare('SELECT total_changes() AS c').get()?.c ?? 0)
    expect(totalAfterMixed - totalAfterOne).toBe(3)

    const stored = readPRCheckContexts(db, prKey, headSha)
    expect(stored.size).toBe(50)
    expect(stored.has('ci/job-0')).toBe(false)
    expect(stored.get('ci/job-10')?.lastState).toBe('passed')
    expect(stored.get('ci/job-20')?.lastState).toBe('failed')
    expect(stored.get('ci/job-50')?.lastState).toBe('passed')
  })
})
