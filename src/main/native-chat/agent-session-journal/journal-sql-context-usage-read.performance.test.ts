import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import Database from '../../sqlite/sync-database'
import { migrateJournalDomainSchema } from './journal-domain-schema'
import { CONTEXT_WINDOW_FALLBACK_SQL } from './journal-sql-context-usage-read'

// MS-C1-05: the memory-save trigger reads context usage on every eligible turn end. When the newest
// turn rows hold no window, the window comes from its own index. A chat whose turns state a window
// on every row holds thousands of them, so that read must visit a bounded number of index rows and
// never sort all of them. Checked on the plan, as the other journal look-back guards are.

const directories: string[] = []
afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

type PlanRow = { id: number; parent: number; detail: string }

it('finds the held window from a bounded run of its index, never sorting every window row', () => {
  const directory = mkdtempSync(join(tmpdir(), 'orca-context-usage-read-'))
  directories.push(directory)
  const db = new Database(join(directory, 'journal.sqlite'))
  try {
    migrateJournalDomainSchema(db)
    const plan: PlanRow[] = db
      .prepare(`EXPLAIN QUERY PLAN ${CONTEXT_WINDOW_FALLBACK_SQL}`)
      .all('chat', 'epoch', -1)
      .map((row) => ({
        id: Number(row.id),
        parent: Number(row.parent),
        detail: String(row.detail)
      }))
    const search = plan.find((row) => row.detail.includes('journal_items_context_window'))
    expect(search?.detail).toMatch(/^SEARCH /)
    // The index search runs inside the LIMITed subquery, in index order: any sort is of that
    // bounded run, never a sort over the search itself.
    for (const sort of plan.filter((row) => row.detail.startsWith('USE TEMP B-TREE'))) {
      expect(sort.parent).not.toBe(search?.parent)
    }
  } finally {
    db.close()
  }
})
