import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { openJournalDomainDatabase } from './database/journal-domain-database'
import { JOURNAL_PRODUCER_ORDINAL_INDEX } from './database/journal-producer-ordinal-index'
import { itemsByKindHeadersSql } from './journal-items-by-kind-page'

// A helper's rebuild pages through its own rows at each reopen of a kept chat. Through an index
// without its kind and ordinal, every page rescans and re-sorts all its rows (quadratic in its
// history); this one seeks each page's start, so the visit stays linear.

const directories: string[] = []
afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

it("pages one subagent's rows by seeking its kind and ordinal, never sorting them", () => {
  const directory = mkdtempSync(join(tmpdir(), 'items-by-agent-perf-'))
  directories.push(directory)
  const { db } = openJournalDomainDatabase(join(directory, 'journal.db'))
  db.exec(JOURNAL_PRODUCER_ORDINAL_INDEX)
  for (const running of [false, true]) {
    const plan = db
      .prepare(`EXPLAIN QUERY PLAN ${itemsByKindHeadersSql(running, true)}`)
      .all('chat', 'epoch', 'helper', 'tool-call', 0, 257)
      .map((row) => String(row.detail))
      .join('\n')
    expect(plan).toContain('journal_items_producer_ordinal')
    expect(plan).not.toContain('TEMP B-TREE')
  }
  db.close()
})

it('seeks the owning turn before reading running-tool headers', () => {
  const directory = mkdtempSync(join(tmpdir(), 'running-tools-by-turn-'))
  directories.push(directory)
  const { db } = openJournalDomainDatabase(join(directory, 'journal.db'))
  const plan = db
    .prepare(`EXPLAIN QUERY PLAN ${itemsByKindHeadersSql(true, false, true)}`)
    .all('chat', 'epoch', 'live-turn', 'tool-call', 0, 257)
    .map((row) => String(row.detail))
    .join('\n')
  expect(plan).toContain('journal_items_stop_turn (session_id=? AND epoch=? AND turn_item_id=?)')
  db.close()
})
