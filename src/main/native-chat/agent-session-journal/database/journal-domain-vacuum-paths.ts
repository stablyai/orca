import { dirname, join } from 'node:path'

/** Meta stamp written inside the compacted copy once verified so compaction runs at most once. */
export const JOURNAL_COMPACTION_V1_DONE = 'journal.compaction.v1_done'
export const JOURNAL_PENDING_COMPACT_FILE = '.journal-domain-compact-pending.db'
export const JOURNAL_PENDING_MANIFEST_FILE = '.journal-domain-compact-pending.json'
export const JOURNAL_RETIRED_COMPACT_PREFIX = '.journal-domain-compact-retired-'

export type JournalDatabaseStatRevision = {
  dev: string
  ino: string
  size: string
  mtimeNs: string
  ctimeNs: string
}

export type JournalDatabaseFileRevision = JournalDatabaseStatRevision & {
  changeCounter: number
}

export type JournalDatabaseLogicalRevision = {
  maxItemRowId: number
  maxRecordRowId: number
  maxChatRowId: number
  maxEventRowId: number
  maxMetaRowId: number
}

export type JournalPendingVacuumSwapManifest = {
  version: 1
  compactFile: typeof JOURNAL_PENDING_COMPACT_FILE
  doneStamp: string
  compactSize: number
  beforeBytes: number
  fileRevision: JournalDatabaseFileRevision
  logicalRevision: JournalDatabaseLogicalRevision
}

export type JournalVacuumCompactionEligibility =
  | { status: 'done' }
  | { status: 'missing-cursors' }
  | { status: 'empty' }
  | { status: 'waiting' }
  | { status: 'ready'; maxRowId: number }

export type JournalVacuumSnapshotPrepareResult =
  | { status: 'already-done' }
  | { status: 'not-ready' }
  | { status: 'busy'; reason: string }
  | {
      status: 'low-disk'
      directory: string
      currentDbBytes: number
      requiredBytes: number
      freeBytes: number
    }
  | {
      status: 'prepared'
      commitRevision: number
      dataVersion: number
      statRevision: JournalDatabaseStatRevision
      beforeBytes: number
    }

export type JournalVacuumSnapshotStageRequest = {
  compactPath: string
  doneStamp: string
  compactSize: number
  beforeBytes: number
  commitRevision: number
  dataVersion: number
  fileRevision: JournalDatabaseFileRevision
  logicalRevision: JournalDatabaseLogicalRevision
}

export type JournalPendingSwapApplyResult =
  | { status: 'none' }
  | { status: 'swapped'; beforeBytes: number; afterBytes: number; swapMs: number }
  | { status: 'discarded'; reason: string }

export function journalDomainCompactionTempPath(
  dbPath: string,
  pid = process.pid,
  runId?: number
): string {
  const suffix = runId === undefined ? '' : `-${runId}`
  return join(dirname(dbPath), `.journal-domain-compact-${pid}${suffix}.db`)
}

export function journalDomainPendingCompactPath(dbPath: string): string {
  return join(dirname(dbPath), JOURNAL_PENDING_COMPACT_FILE)
}

export function journalDomainPendingManifestPath(dbPath: string): string {
  return join(dirname(dbPath), JOURNAL_PENDING_MANIFEST_FILE)
}

export function journalDomainCompactionBackupPath(dbPath: string): string {
  return `${dbPath}.bak`
}

export function journalDomainRetiredCompactPath(dbPath: string, tag: string): string {
  return join(dirname(dbPath), `${JOURNAL_RETIRED_COMPACT_PREFIX}${tag}.db`)
}
