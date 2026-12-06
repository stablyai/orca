import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { openJournalDomainDatabase } from './database/journal-domain-database'
import { JOURNAL_PRODUCER_ORDINAL_INDEX } from './database/journal-producer-ordinal-index'
import type { AgentJournalRenderItem } from '../../../shared/agent-session/journal/agent-session-journal-types'
import {
  budgetItemsByKindPage,
  itemsByKindHeadersSql,
  type ItemsByKindRowRead
} from './journal-items-by-kind-page'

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

// A preview page decodes and projects each row it reads (up to 64 MiB of stored JSON). A page held
// open past a row that went alone read the next row only to drop it, and the next page read it again.
it('reads no row past a page that a lone row closed', () => {
  const reads: number[] = []
  const rows = [1, 2, 3].map((ordinal) => ({ ordinal }))
  const read = (row: Record<string, unknown>): ItemsByKindRowRead => {
    const ordinal = Number(row.ordinal)
    reads.push(ordinal)
    const item: AgentJournalRenderItem = {
      itemId: `row-${ordinal}`,
      revision: 1,
      sequence: ordinal,
      observedAt: ordinal,
      body: { kind: 'turn', turnId: `turn-${ordinal}`, state: 'completed' }
    }
    return ordinal === 2
      ? { bytes: 200_000, item: () => item, alone: true }
      : { bytes: 100, item: () => item }
  }
  const pages: string[][] = []
  for (let after = 0, more = true; more;) {
    const page = budgetItemsByKindPage(rows.slice(after), null, 1_000_000, read)
    pages.push(page.items.map((item) => item.itemId))
    more = page.nextOrdinal !== null
    after = page.nextOrdinal ?? after
  }
  expect(pages).toEqual([['row-1'], ['row-2'], ['row-3']])
  // The lone row is read again only for the page it goes alone on; row 3 is read once.
  expect(reads).toEqual([1, 2, 2, 3])
})
