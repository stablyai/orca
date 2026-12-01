import Database from '../../../sqlite/sync-database'
import { journalPragmaNumber } from './journal-database'
import { JOURNAL_DOMAIN_SCHEMA_VERSION } from './journal-domain-migrations'

/** Meta stamp written inside the compacted copy once verified so compaction runs at most once. */
export const JOURNAL_COMPACTION_V1_DONE = 'journal.compaction.v1_done'

/** Defense-in-depth check before deleting a leftover Windows `.bak` on startup. */
export function hasCompactedDatabaseMarker(dbPath: string): boolean {
  try {
    const db = new Database(dbPath, { readonly: true, fileMustExist: true })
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

export function stampAndVerifyCompactedCopy(
  compactPath: string,
  expected: ExpectedParityCounts,
  doneStamp: string
): void {
  // Stamp in DELETE journal mode with FULL sync so no -wal/-shm sidecars remain on the copy.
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
