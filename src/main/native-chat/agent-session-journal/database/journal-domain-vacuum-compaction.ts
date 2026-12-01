import { existsSync, rmSync, statSync } from 'node:fs'
import { dirname } from 'node:path'
import type Database from '../../../sqlite/sync-database'
import { journalSqlFailure } from '../journal-sql-failure'
import type { JournalSqlRequest, JournalSqlResponse } from '../journal-sql-protocol'
import { tryFoldJournalTextTails } from '../journal-text-tail'
import { JOURNAL_BUSY_TIMEOUT_MS } from './journal-database'
import {
  checkJournalVacuumDiskSpace,
  journalDomainCompactionBackupPath,
  swapCompactedJournalFile,
  type JournalVacuumFileSwapHooks
} from './journal-domain-vacuum-files'
import {
  fileRevisionsEqual,
  journalDomainPendingCompactPath,
  journalDomainPendingManifestPath,
  readDatabaseFileRevision,
  readPendingSwapManifest,
  removePendingSwapArtifacts,
  type JournalDatabaseFileRevision
} from './journal-domain-vacuum-manifest'
import {
  JOURNAL_COMPACTION_V1_DONE,
  hasCompactedDatabaseMarker,
  logicalRevisionsEqual,
  readJournalLogicalRevisionImmutable
} from './journal-domain-vacuum-verify'

export { JOURNAL_COMPACTION_V1_DONE }

/** Backfill cursors from derived-JSON cleanup and stored-output v2 compaction. */
export const JOURNAL_DERIVED_JSON_CLEANUP_CURSOR = 'journal.derived-json-cleanup.cursor'
export const JOURNAL_STORED_OUTPUT_V2_CURSOR = 'journal.stored-output.v2.cursor'

const POSITIVE_INT_PATTERN = /^\d+$/

export type JournalVacuumCompactionEligibility =
  | { status: 'done' }
  | { status: 'missing-cursors' }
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
      fileRevision: JournalDatabaseFileRevision
      beforeBytes: number
    }

export type JournalPendingSwapApplyResult =
  | { status: 'none' }
  | { status: 'swapped'; beforeBytes: number; afterBytes: number; swapMs: number }
  | { status: 'discarded'; reason: string }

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
      JOURNAL_STORED_OUTPUT_V2_CURSOR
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
  const storedOutputCursor = parseCursorValue(meta.get(JOURNAL_STORED_OUTPUT_V2_CURSOR))
  if (derivedCursor === null || storedOutputCursor === null) {
    return { status: 'missing-cursors' }
  }
  const maxRow = db.prepare('SELECT MAX(rowid) AS max_rowid FROM journal_items').get()
  const maxRowId =
    maxRow?.max_rowid === null || maxRow?.max_rowid === undefined ? 0 : Number(maxRow.max_rowid)
  if (maxRowId === 0 && (derivedCursor === 0 || storedOutputCursor === 0)) {
    return { status: 'waiting' }
  }
  return derivedCursor >= maxRowId && storedOutputCursor >= maxRowId
    ? { status: 'ready', maxRowId }
    : { status: 'waiting' }
}

/**
 * Non-blocking writer-side preparation before spawning the background read-only worker:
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

  const current = readDatabaseFileRevision(dbPath)
  if (!current || current.walSize !== 0 || current.hasRollbackJournal) {
    return { status: 'busy', reason: 'wal-not-empty' }
  }
  return {
    status: 'prepared',
    commitRevision,
    fileRevision: current.revision,
    beforeBytes: Number(current.revision.size)
  }
}

export function verifyJournalVacuumSnapshot(params: {
  dbPath: string
  currentCommitRevision: number
  expectedCommitRevision: number
  expectedFileRevision: JournalDatabaseFileRevision
}): boolean {
  if (params.currentCommitRevision !== params.expectedCommitRevision) {
    return false
  }
  const current = readDatabaseFileRevision(params.dbPath)
  return (
    current !== null &&
    current.walSize === 0 &&
    !current.hasRollbackJournal &&
    fileRevisionsEqual(current.revision, params.expectedFileRevision)
  )
}

/** Handles non-transactional vacuum snapshot prepare/verify control messages inside the writer worker. */
export function runJournalVacuumSnapshotControl(
  request: JournalSqlRequest,
  state: {
    db: Database.Database | undefined
    dbPath: string
    readOnly: boolean
    fault: unknown
    commitRevision: number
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
  if (request.command.type === 'vacuum-snapshot-verify') {
    return {
      type: 'vacuum-snapshot-verified',
      id: request.id,
      valid:
        !state.readOnly &&
        !state.fault &&
        Boolean(state.db) &&
        verifyJournalVacuumSnapshot({
          dbPath: state.dbPath,
          currentCommitRevision: state.commitRevision,
          expectedCommitRevision: request.command.commitRevision,
          expectedFileRevision: request.command.fileRevision
        })
    }
  }
  return null
}

/**
 * Runs at startup before the live database is opened. Swaps a verified pending-swap copy only if
 * the live database's on-disk and O(1) logical revisions still match the snapshot; otherwise discards it.
 */
export function applyPendingJournalVacuumSwap(
  dbPath: string,
  hooks: JournalVacuumFileSwapHooks = {}
): JournalPendingSwapApplyResult {
  const manifestPath = journalDomainPendingManifestPath(dbPath)
  if (!existsSync(manifestPath)) {
    return { status: 'none' }
  }
  const manifest = readPendingSwapManifest(dbPath)
  const pendingPath = journalDomainPendingCompactPath(dbPath)
  if (!manifest || !existsSync(pendingPath) || !existsSync(dbPath)) {
    removePendingSwapArtifacts(dbPath)
    return { status: 'discarded', reason: 'invalid-manifest-or-missing-file' }
  }
  try {
    if (statSync(pendingPath).size !== manifest.compactSize) {
      removePendingSwapArtifacts(dbPath)
      return { status: 'discarded', reason: 'compact-size-mismatch' }
    }
  } catch {
    removePendingSwapArtifacts(dbPath)
    return { status: 'discarded', reason: 'compact-stat-failed' }
  }

  const currentFile = readDatabaseFileRevision(dbPath)
  if (
    !currentFile ||
    currentFile.walSize !== 0 ||
    currentFile.hasRollbackJournal ||
    !fileRevisionsEqual(currentFile.revision, manifest.fileRevision)
  ) {
    removePendingSwapArtifacts(dbPath)
    return { status: 'discarded', reason: 'file-revision-changed' }
  }

  const currentLogical = readJournalLogicalRevisionImmutable(dbPath)
  if (!currentLogical || !logicalRevisionsEqual(currentLogical, manifest.logicalRevision)) {
    removePendingSwapArtifacts(dbPath)
    return { status: 'discarded', reason: 'logical-revision-changed' }
  }

  const startedAt = performance.now()
  try {
    swapCompactedJournalFile(pendingPath, dbPath, dirname(dbPath), {
      ...hooks,
      verifyBeforeRemovingBackup: hooks.verifyBeforeRemovingBackup ?? hasCompactedDatabaseMarker
    })
    rmSync(manifestPath, { force: true })
    return {
      status: 'swapped',
      beforeBytes: manifest.beforeBytes,
      afterBytes: statSync(dbPath).size,
      swapMs: performance.now() - startedAt
    }
  } catch (error) {
    // If Windows double-rename left dbPath missing with `.bak` holding user data, propagate fatally
    // so initializeJournalDomainDatabase never creates an empty DB over `.bak`.
    if (!existsSync(dbPath) && existsSync(journalDomainCompactionBackupPath(dbPath))) {
      throw error
    }
    removePendingSwapArtifacts(dbPath)
    console.warn(
      '[agent-session-journal] pending DB compaction swap failed; keeping live DB',
      error
    )
    return { status: 'discarded', reason: 'swap-failed' }
  }
}
