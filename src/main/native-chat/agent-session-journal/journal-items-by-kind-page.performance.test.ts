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

it.each([1_000, 10_000])('seeks running tools by ordinal past %s settled rows', (settled) => {
  const directory = mkdtempSync(join(tmpdir(), 'running-tools-by-turn-'))
  directories.push(directory)
  const { db } = openJournalDomainDatabase(join(directory, 'journal.db'))
  try {
    const sql = itemsByKindHeadersSql(true, false, true)
    const prefix = ['chat', 'epoch', 'live-turn', 'tool-call'] as const
    db.prepare(`
      WITH RECURSIVE ordinals(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM ordinals WHERE n<?)
      INSERT INTO journal_items
        (session_id,epoch,item_id,ordinal,revision,sequence,sequence_index,owner_fence,
         turn_item_id,kind,lifecycle_state,payload_json)
      SELECT 'chat','epoch',CAST(n AS TEXT),n,1,n,0,1,
        CASE WHEN n%5=2 THEN 'old-turn' ELSE 'live-turn' END,'tool-call',
        CASE WHEN n<=? THEN 'completed' ELSE 'running' END,'{}' FROM ordinals
    `).run(settled + 5, settled)
    const plan = db
      .prepare(`EXPLAIN QUERY PLAN ${sql}`)
      .all(...prefix, settled + 1, 2)
      .map((row) => String(row.detail))
      .join('\n')
    expect(plan).toContain('journal_items_unsettled (session_id=? AND epoch=? AND ordinal>?)')
    expect(plan).not.toContain('TEMP B-TREE')
    const page = db.prepare(sql)
    expect(page.all(...prefix, 0, 2).map(({ ordinal }) => ordinal)).toEqual([
      settled + 1,
      settled + 3
    ])
    expect(page.all(...prefix, settled + 3, 2).map(({ ordinal }) => ordinal)).toEqual([
      settled + 4,
      settled + 5
    ])
  } finally {
    db.close()
  }
})
