import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, expect, it } from 'vitest'
import Database from '../../sqlite/sync-database'
import { createJournalTablesSql } from './database/journal-database-schema'
import { journalDatabasePath } from './database/journal-host-database'
import { initializeJournalDomainDatabase, openJournalDomainDatabase } from './database/journal-domain-database'
import { captureJournalLegacySourceReceipt } from './database/journal-legacy-source-capture'
import { JOURNAL_LEGACY_SOURCE_RECEIPT } from './database/journal-legacy-source-receipt'
import { JournalSqlSavedCuts } from './journal-sql-saved-cut'

let directory: string | undefined
afterEach(async () => {
  if (directory) {
    await rm(directory, { recursive: true, force: true })
  }
})

it('distinguishes a ready empty epoch and an absent v3 chat from source uncertainty', async () => {
  directory = await mkdtemp(join(tmpdir(), 'orca-saved-cut-'))
  const filename = journalDatabasePath(directory)
  const source = new Database(filename)
  source.exec(createJournalTablesSql())
  source.pragma('user_version=3')
  source.prepare('INSERT INTO journal_rows VALUES (?,?,?,?,?)').run('orphan', 'epoch', 1, 0, '{}')
  source.close()

  const destination = await initializeJournalDomainDatabase(directory)
  const { db } = openJournalDomainDatabase(destination)
  const cuts = new JournalSqlSavedCuts(filename)
  try {
    db.prepare('INSERT INTO journal_chat_state(session_id,workspace_id,epoch) VALUES(?,?,?)').run('ready', 'ws', 'epoch')
    expect(cuts.read(db, 'ready')).toEqual({ kind: 'empty' })
    expect(cuts.read(db, 'record-only')).toEqual({ kind: 'empty' })
    expect(cuts.read(db, 'orphan')).toEqual({ kind: 'unavailable' })

    db.prepare('INSERT INTO agent_session_store_meta VALUES(?,?)').run('journal.legacy-compare:record-only', 'pending')
    expect(cuts.read(db, 'record-only')).toEqual({ kind: 'unavailable' })
    db.prepare('DELETE FROM agent_session_store_meta WHERE key=?').run('journal.legacy-compare:record-only')
    const changed = new Database(filename)
    try {
      changed.exec('ALTER TABLE journal_rows RENAME COLUMN row_json TO unexpected')
    } finally {
      changed.close()
    }
    expect(cuts.read(db, 'record-only')).toEqual({ kind: 'unavailable' })
    db.prepare('UPDATE agent_session_store_meta SET value=? WHERE key=?').run(
      JSON.stringify(captureJournalLegacySourceReceipt(filename)), JOURNAL_LEGACY_SOURCE_RECEIPT
    )
    expect(cuts.read(db, 'record-only')).toEqual({ kind: 'unavailable' })
  } finally {
    cuts.close()
    db.close()
  }
})

it('does not certify an absent main with a surviving WAL companion', async () => {
  directory = await mkdtemp(join(tmpdir(), 'orca-saved-cut-'))
  const filename = journalDatabasePath(directory)
  const { db } = openJournalDomainDatabase(await initializeJournalDomainDatabase(directory))
  const cuts = new JournalSqlSavedCuts(filename)
  try {
    expect(cuts.read(db, 'quiet')).toEqual({ kind: 'empty' })
    await writeFile(`${filename}-wal`, 'unsettled')
    expect(cuts.read(db, 'quiet')).toEqual({ kind: 'unavailable' })
  } finally {
    cuts.close()
    db.close()
  }
})
