import { afterEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openJournalDomainDatabase } from './journal-domain-database'
import { runJournalTransaction } from './journal-database'
import { installJournalEndedTurnCounts } from './journal-ended-turn-counts'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function countTopLevelPopulationInserts(sql: string): number {
  const withoutTriggerBodies = sql.replace(/\bBEGIN\b[\s\S]*?\bEND\b\s*;/gi, '')
  return withoutTriggerBodies.match(/\bINSERT\s+INTO\b/gi)?.length ?? 0
}

// Guards PR #68957: reopening an already-initialized journal must not re-run the
// ended-turn count population INSERTs (which scanned journal_items on every writer open).
it('submits zero top-level population INSERTs when reopening an initialized journal', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ended-turn-counts-perf-'))
  dirs.push(dir)
  const dbPath = join(dir, 'journal.db')

  const first = openJournalDomainDatabase(dbPath)
  first.db
    .prepare(
      `INSERT INTO journal_items(session_id,epoch,item_id,ordinal,revision,sequence,sequence_index,owner_fence,hidden,turn_marker,context_clear,lifecycle_state,turn_id,payload_json)
       VALUES('chat','epoch','item-1',1,1,1,0,1,0,1,0,'completed','turn-1','{"body":{"kind":"turn"}}')`
    )
    .run()
  runJournalTransaction(first.db, (writer) => installJournalEndedTurnCounts(writer))
  first.db.close()

  const reopened = openJournalDomainDatabase(dbPath)
  const originalExec = reopened.db.exec.bind(reopened.db)
  let populationInserts = 0
  const spy = vi.spyOn(reopened.db, 'exec').mockImplementation((sql) => {
    populationInserts += countTopLevelPopulationInserts(sql)
    return originalExec(sql)
  })
  try {
    runJournalTransaction(reopened.db, (writer) => installJournalEndedTurnCounts(writer))
  } finally {
    spy.mockRestore()
    reopened.db.close()
  }

  expect(populationInserts).toBe(0)
})
