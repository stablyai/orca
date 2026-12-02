import { renameSync } from 'node:fs'
import { dirname } from 'node:path'
import type Database from '../../../sqlite/sync-database'
import { JOURNAL_DERIVED_JSON_CLEANUP_CURSOR } from '../journal-derived-json-cleanup'
import { journalSqlFailure } from '../journal-sql-failure'
import type { JournalSqlRequest, JournalSqlResponse } from '../journal-sql-protocol'
import { JOURNAL_STORED_OUTPUT_CURSOR } from '../journal-stored-output-rewrite'
import { tryFoldJournalTextTails } from '../journal-text-tail'
import { JOURNAL_BUSY_TIMEOUT_MS, journalPragmaNumber } from './journal-database'
import {
  checkJournalVacuumDiskSpace,
  fsyncDirectory,
  removeDatabaseWithSidecars
} from './journal-domain-vacuum-files'
import {
  journalDomainPendingCompactPath,
  readDatabaseStatRevision,
  removePendingSwapArtifacts,
  statRevisionsEqual,
  writePendingSwapManifest
} from './journal-domain-vacuum-manifest'
import {
  JOURNAL_COMPACTION_V1_DONE,
  JOURNAL_PENDING_COMPACT_FILE,
  type JournalVacuumCompactionEligibility,
  type JournalVacuumSnapshotPrepareResult,
  type JournalVacuumSnapshotStageRequest
} from './journal-domain-vacuum-paths'
export {
  applyPendingJournalVacuumSwap,
  type JournalPendingSwapApplyResult
} from './journal-domain-vacuum-swap'

export {
  JOURNAL_COMPACTION_V1_DONE,
  JOURNAL_DERIVED_JSON_CLEANUP_CURSOR,
  JOURNAL_STORED_OUTPUT_CURSOR as JOURNAL_STORED_OUTPUT_V2_CURSOR,
  type JournalVacuumCompactionEligibility,
  type JournalVacuumSnapshotPrepareResult
}

const POSITIVE_INT_PATTERN = /^\d+$/

function parseCursorValue(value: unknown): number | null {
  if (typeof value !== 'string' || !POSITIVE_INT_PATTERN.test(value)) {
    return null
  }
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null
}

/**
 * Compaction is eligible once `journal.compaction.v1_done` is absent and both backfill cursors
 * (`derived-json-cleanup` and `stored-output.v2`) have reached the end of `journal_items`.
 */
export function readJournalVacuumCompactionEligibility(
  db: Database.Database
): JournalVacuumCompactionEligibility {
  const rows = db
    .prepare('SELECT key, value FROM agent_session_store_meta WHERE key IN (?, ?, ?)')
    .all(
      JOURNAL_COMPACTION_V1_DONE,
      JOURNAL_DERIVED_JSON_CLEANUP_CURSOR,
      JOURNAL_STORED_OUTPUT_CURSOR
    )
  const meta = new Map<string, string>()
  for (const row of rows) {
    if (typeof row.key === 'string' && typeof row.value === 'string') {
      meta.set(row.key, row.value)
    }
  }
  const doneValue = meta.get(JOURNAL_COMPACTION_V1_DONE)
  if (doneValue !== undefined && doneValue.length > 0) {
    return { status: 'done' }
  }
  const derivedCursor = parseCursorValue(meta.get(JOURNAL_DERIVED_JSON_CLEANUP_CURSOR))
  const storedOutputCursor = parseCursorValue(meta.get(JOURNAL_STORED_OUTPUT_CURSOR))
  if (derivedCursor === null || storedOutputCursor === null) {
    return { status: 'missing-cursors' }
  }
  const maxRow = db.prepare('SELECT MAX(rowid) AS max_rowid FROM journal_items').get()
  const maxRowId =
    maxRow?.max_rowid === null || maxRow?.max_rowid === undefined ? 0 : Number(maxRow.max_rowid)
  if (maxRowId === 0) {
    return { status: 'empty' }
  }
  return derivedCursor >= maxRowId && storedOutputCursor >= maxRowId
    ? { status: 'ready', maxRowId }
    : { status: 'waiting' }
}

/**
 * Non-blocking writer-side preparation before spawning the background read-only process:
 * checks eligibility and disk headroom, folds tails, runs a zero-wait checkpoint(TRUNCATE),
 * and records the exact on-disk file revision and writer commit revision.
 */
export function prepareJournalVacuumSnapshot(params: {
  db: Database.Database
  dbPath: string
  commitRevision: number
  diskOptions?: Parameters<typeof checkJournalVacuumDiskSpace>[2]
}): JournalVacuumSnapshotPrepareResult {
  const { db, dbPath, commitRevision, diskOptions } = params
  const eligibility = readJournalVacuumCompactionEligibility(db)
  if (eligibility.status === 'done') {
    return { status: 'already-done' }
  }
  if (eligibility.status !== 'ready') {
    return { status: 'not-ready' }
  }

  const dbDir = dirname(dbPath)
  const disk = checkJournalVacuumDiskSpace(dbPath, dbDir, diskOptions)
  if (!disk.ok) {
    console.warn(
      `[agent-session-journal] skipping one-time DB compaction: low disk space on ${disk.directory} ` +
        `(free=${disk.freeBytes}B < required=${disk.requiredBytes}B for db=${disk.currentDbBytes}B)`
    )
    return {
      status: 'low-disk',
      directory: disk.directory,
      currentDbBytes: disk.currentDbBytes,
      requiredBytes: disk.requiredBytes,
      freeBytes: disk.freeBytes
    }
  }

  tryFoldJournalTextTails(db)
  const journalMode = String(db.pragma('journal_mode', { simple: true })).toLowerCase()
  if (journalMode === 'wal') {
    db.pragma('busy_timeout = 0')
    try {
      const ckpt = db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get()
      const busy = Number(ckpt?.busy ?? 1)
      const log = Number(ckpt?.log ?? -1)
      const checkpointed = Number(ckpt?.checkpointed ?? -1)
      if (busy !== 0 || log < 0 || log !== checkpointed) {
        return { status: 'busy', reason: 'wal-checkpoint-busy' }
      }
    } finally {
      db.pragma(`busy_timeout = ${JOURNAL_BUSY_TIMEOUT_MS}`)
    }
  }

  // Use lstat-only metadata + SQLite's own connection here: opening/closing any raw fd to dbPath
  // on POSIX would release the process's fcntl locks held by this live SQLite writer connection.
  const current = readDatabaseStatRevision(dbPath)
  if (!current || current.walSize !== 0 || current.hasRollbackJournal) {
    return { status: 'busy', reason: 'wal-not-empty' }
  }
  const dataVersion = journalPragmaNumber(db, 'data_version')
  return {
    status: 'prepared',
    commitRevision,
    dataVersion,
    statRevision: current.revision,
    beforeBytes: Number(current.revision.size)
  }
}

/** Atomically verifies no commit occurred and publishes the pending swap inside the writer worker. */
export function stageJournalVacuumSnapshot(params: {
  db: Database.Database
  dbPath: string
  currentCommitRevision: number
  stage: JournalVacuumSnapshotStageRequest
}): boolean {
  const { db, dbPath, currentCommitRevision, stage } = params
  const current = readDatabaseStatRevision(dbPath)
  const unchanged =
    currentCommitRevision === stage.commitRevision &&
    journalPragmaNumber(db, 'data_version') === stage.dataVersion &&
    current !== null &&
    current.walSize === 0 &&
    !current.hasRollbackJournal &&
    statRevisionsEqual(current.revision, stage.fileRevision)
  if (!unchanged) {
    removeDatabaseWithSidecars(stage.compactPath)
    return false
  }
  try {
    const pendingPath = journalDomainPendingCompactPath(dbPath)
    removePendingSwapArtifacts(dbPath)
    renameSync(stage.compactPath, pendingPath)
    fsyncDirectory(dirname(dbPath))
    writePendingSwapManifest(dbPath, {
      version: 1,
      compactFile: JOURNAL_PENDING_COMPACT_FILE,
      doneStamp: stage.doneStamp,
      compactSize: stage.compactSize,
      beforeBytes: stage.beforeBytes,
      fileRevision: stage.fileRevision,
      logicalRevision: stage.logicalRevision
    })
    return true
  } catch (error) {
    removeDatabaseWithSidecars(stage.compactPath)
    try {
      removePendingSwapArtifacts(dbPath)
    } catch {
      /* Best-effort cleanup on publish error; startup recovery also reaps unmanifested copies. */
    }
    throw error
  }
}

/** Handles non-transactional vacuum snapshot prepare/stage controls and invalidation on the writer. */
export function runJournalVacuumSnapshotControl(
  request: JournalSqlRequest,
  state: {
    db: Database.Database | undefined
    dbPath: string
    readOnly: boolean
    fault: unknown
    commitRevision: number
    markPendingSwapStaged: (staged: boolean) => void
  }
): JournalSqlResponse | null {
  if (request.command.type === 'vacuum-snapshot-prepare') {
    try {
      return {
        type: 'vacuum-snapshot-prepared',
        id: request.id,
        result:
          state.readOnly || state.fault || !state.db
            ? { status: 'busy', reason: 'read-only-or-fault' }
            : prepareJournalVacuumSnapshot({
                db: state.db,
                dbPath: state.dbPath,
                commitRevision: state.commitRevision
              })
      }
    } catch (error) {
      return {
        type: 'failed',
        id: request.id,
        outcome: 'not-dispatched',
        error: journalSqlFailure(error)
      }
    }
  }
  if (request.command.type === 'vacuum-snapshot-stage') {
    try {
      if (state.readOnly || state.fault || !state.db) {
        removeDatabaseWithSidecars(request.command.stage.compactPath)
        state.markPendingSwapStaged(false)
        return { type: 'vacuum-snapshot-staged', id: request.id, staged: false }
      }
      const staged = stageJournalVacuumSnapshot({
        db: state.db,
        dbPath: state.dbPath,
        currentCommitRevision: state.commitRevision,
        stage: request.command.stage
      })
      state.markPendingSwapStaged(staged)
      return { type: 'vacuum-snapshot-staged', id: request.id, staged }
    } catch (error) {
      return {
        type: 'failed',
        id: request.id,
        outcome: 'not-dispatched',
        error: journalSqlFailure(error)
      }
    }
  }
  return null
}

/** Best-effort cleanup of a staged pending swap inside the writer worker when a write commits. */
export function discardStagedVacuumSwapOnWrite(dbPath: string): void {
  try {
    removePendingSwapArtifacts(dbPath)
  } catch (error) {
    console.warn('[agent-session-journal] removing invalidated pending swap failed', error)
  }
}
