import { pathToFileURL } from 'node:url'
import Database from '../../../sqlite/sync-database'
import { journalPragmaNumber } from './journal-database'
import { JOURNAL_DOMAIN_SCHEMA_VERSION } from './journal-domain-migrations'
import type { JournalDatabaseLogicalRevision } from './journal-domain-vacuum-manifest'

/** Meta stamp written inside the compacted copy once verified so compaction runs at most once. */
export const JOURNAL_COMPACTION_V1_DONE = 'journal.compaction.v1_done'

export type ExpectedParityCounts = { journalItems: number; records: number; chatState: number }

export function readJournalParityCounts(db: Database.Database): ExpectedParityCounts {
  const count = (table: string) =>
    Number(db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get()?.count ?? 0)
  return {
    journalItems: count('journal_items'),
    records: count('agent_session_records'),
    chatState: count('journal_chat_state')
  }
}

/** O(1) B-tree rightmost-leaf revision summary used to detect any commit between snapshot and swap. */
export function readJournalLogicalRevision(db: Database.Database): JournalDatabaseLogicalRevision {
  const max = (sql: string) => Number(db.prepare(sql).get()?.m ?? 0)
  return {
    maxItemRowId: max('SELECT MAX(rowid) AS m FROM journal_items'),
    maxRecordRowId: max('SELECT MAX(rowid) AS m FROM agent_session_records'),
    maxChatRowId: max('SELECT MAX(rowid) AS m FROM journal_chat_state'),
    maxEventSeq: max('SELECT MAX(sequence) AS m FROM journal_events'),
    maxMetaRowId: max('SELECT MAX(rowid) AS m FROM agent_session_store_meta')
  }
}

export function logicalRevisionsEqual(
  a: JournalDatabaseLogicalRevision,
  b: JournalDatabaseLogicalRevision
): boolean {
  return (
    a.maxItemRowId === b.maxItemRowId &&
    a.maxRecordRowId === b.maxRecordRowId &&
    a.maxChatRowId === b.maxChatRowId &&
    a.maxEventSeq === b.maxEventSeq &&
    a.maxMetaRowId === b.maxMetaRowId
  )
}

function openImmutableReadOnly(dbPath: string): Database.Database {
  const uri = `${pathToFileURL(dbPath).href}?mode=ro&immutable=1`
  return new Database(uri, { readonly: true })
}

/** Reads the logical revision without creating `-wal`/`-shm` sidecars or mutating file mtimes. */
export function readJournalLogicalRevisionImmutable(
  dbPath: string
): JournalDatabaseLogicalRevision | null {
  try {
    const db = openImmutableReadOnly(dbPath)
    try {
      return readJournalLogicalRevision(db)
    } finally {
      db.close()
    }
  } catch {
    return null
  }
}

/** Defense-in-depth check before deleting a leftover Windows `.bak` on startup (zero sidecars). */
export function hasCompactedDatabaseMarker(dbPath: string): boolean {
  try {
    const db = openImmutableReadOnly(dbPath)
    try {
      const row = db
        .prepare('SELECT value FROM agent_session_store_meta WHERE key=?')
        .get(JOURNAL_COMPACTION_V1_DONE)
      return typeof row?.value === 'string' && row.value.length > 0
    } finally {
      db.close()
    }
  } catch {
    return false
  }
}

export function stampAndVerifyCompactedCopy(
  compactPath: string,
  expected: ExpectedParityCounts,
  doneStamp: string
): void {
  const writable = new Database(compactPath)
  try {
    writable.pragma('synchronous = FULL')
    writable.pragma('fullfsync = ON')
    writable
      .prepare('INSERT OR REPLACE INTO agent_session_store_meta (key, value) VALUES (?, ?)')
      .run(JOURNAL_COMPACTION_V1_DONE, doneStamp)
  } finally {
    writable.close()
  }

  const verify = new Database(compactPath, { readonly: true, fileMustExist: true })
  try {
    const quickCheck = verify.prepare('PRAGMA quick_check').all()
    if (quickCheck.length !== 1 || quickCheck[0]?.quick_check !== 'ok') {
      throw new Error(
        `compacted journal failed quick_check: ${JSON.stringify(quickCheck.slice(0, 3))}`
      )
    }
    const userVersion = journalPragmaNumber(verify, 'user_version')
    if (userVersion !== JOURNAL_DOMAIN_SCHEMA_VERSION) {
      throw new Error(
        `compacted journal user_version mismatch: expected ${JOURNAL_DOMAIN_SCHEMA_VERSION}, got ${userVersion}`
      )
    }
    const autoVacuum = journalPragmaNumber(verify, 'auto_vacuum')
    if (autoVacuum !== 2) {
      throw new Error(`compacted journal auto_vacuum mismatch: expected 2, got ${autoVacuum}`)
    }
    const actual = readJournalParityCounts(verify)
    if (
      actual.journalItems !== expected.journalItems ||
      actual.records !== expected.records ||
      actual.chatState !== expected.chatState
    ) {
      throw new Error(
        `compacted journal row-count parity mismatch: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`
      )
    }
    const stamped = verify
      .prepare('SELECT value FROM agent_session_store_meta WHERE key=?')
      .get(JOURNAL_COMPACTION_V1_DONE)
    if (stamped?.value !== doneStamp) {
      throw new Error('compacted journal missing compaction done marker')
    }
  } finally {
    verify.close()
  }
}
