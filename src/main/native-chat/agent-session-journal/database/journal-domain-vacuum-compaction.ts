import { statSync } from 'node:fs'
import { dirname } from 'node:path'
import type Database from '../../../sqlite/sync-database'
import { hardenSqliteDatabaseFiles } from '../../../sqlite/harden-database-files'
import { tryFoldJournalTextTails } from '../journal-text-tail'
import { JOURNAL_BUSY_TIMEOUT_MS } from './journal-database'
import {
  checkJournalVacuumDiskSpace,
  fsyncDirectory,
  fsyncFile,
  journalDomainCompactionTempPath,
  removeAbandonedCompactionFiles,
  removeDatabaseWithSidecars,
  swapCompactedJournalFile,
  type JournalVacuumFileSwapHooks
} from './journal-domain-vacuum-files'
import {
  JOURNAL_COMPACTION_V1_DONE,
  readJournalParityCounts,
  stampAndVerifyCompactedCopy
} from './journal-domain-vacuum-verify'

export { JOURNAL_COMPACTION_V1_DONE }

/** Backfill cursors from derived-JSON cleanup and stored-output v2 compaction. */
export const JOURNAL_DERIVED_JSON_CLEANUP_CURSOR = 'journal.derived-json-cleanup.cursor'
export const JOURNAL_STORED_OUTPUT_V2_CURSOR = 'journal.stored-output.v2.cursor'

const POSITIVE_INT_PATTERN = /^\d+$/

export type JournalVacuumCompactionEligibility =
  | { status: 'done' }
  | { status: 'waiting' }
  | { status: 'ready'; maxRowId: number }

export type JournalVacuumCompactionResult =
  | {
      status: 'compacted'
      beforeBytes: number
      afterBytes: number
      durationMs: number
      swapMs: number
    }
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

export type JournalVacuumSwapHooks = JournalVacuumFileSwapHooks & {
  pid?: number
  now?: number
  statfs?: (path: string) => { bavail: number | bigint; bsize: number | bigint }
  stat?: (path: string) => { size: number; dev: number }
  tempDirectory?: string
  onAfterVacuum?: (compactPath: string) => void
  onBeforeSwap?: (compactPath: string, dbPath: string) => void
}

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
  db: Database.Database,
  options: { allowTrailingNewRows?: boolean; minCursorRowId?: number } = {}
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
    return { status: 'waiting' }
  }
  const maxRow = db.prepare('SELECT MAX(rowid) AS max_rowid FROM journal_items').get()
  const maxRowId =
    maxRow?.max_rowid === null || maxRow?.max_rowid === undefined ? 0 : Number(maxRow.max_rowid)
  if (maxRowId === 0 && (derivedCursor === 0 || storedOutputCursor === 0)) {
    return { status: 'waiting' }
  }
  const requiredRowId =
    options.allowTrailingNewRows &&
    typeof options.minCursorRowId === 'number' &&
    options.minCursorRowId > 0
      ? options.minCursorRowId
      : maxRowId
  return derivedCursor >= requiredRowId && storedOutputCursor >= requiredRowId
    ? { status: 'ready', maxRowId }
    : { status: 'waiting' }
}

function isBusySqliteError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false
  }
  const code = 'errcode' in error ? Number(error.errcode) : undefined
  return (
    code === 5 || code === 6 || /database is locked|SQLITE_BUSY|SQLITE_LOCKED/i.test(error.message)
  )
}

function restoreLiveConnectionLockingMode(db: Database.Database): void {
  try {
    if (db.isTransaction) {
      db.exec('ROLLBACK')
    }
  } catch {
    /* best effort */
  }
  try {
    db.pragma('main.locking_mode = NORMAL')
    db.exec('BEGIN IMMEDIATE; COMMIT')
  } catch {
    /* next transaction releases exclusive lock */
  }
  try {
    db.pragma(`busy_timeout = ${JOURNAL_BUSY_TIMEOUT_MS}`)
  } catch {
    /* best effort */
  }
}

/** Serialized one-time `VACUUM INTO` + verification + atomic swap executed on the writer worker. */
export function compactAndSwapJournalDomainDatabase(params: {
  db: Database.Database
  dbPath: string
  closeLiveDb: () => void
  allowTrailingNewRows?: boolean
  minCursorRowId?: number
  hooks?: JournalVacuumSwapHooks
}): JournalVacuumCompactionResult {
  const { db, dbPath, closeLiveDb, hooks = {} } = params
  const dbDir = dirname(dbPath)
  const startedAt = performance.now()
  const platform = hooks.platform ?? process.platform
  const pid = hooks.pid ?? process.pid
  const now = hooks.now ?? Date.now()

  const eligibility = readJournalVacuumCompactionEligibility(db, {
    allowTrailingNewRows: params.allowTrailingNewRows,
    minCursorRowId: params.minCursorRowId
  })
  if (eligibility.status === 'done') {
    return { status: 'already-done' }
  }
  if (eligibility.status === 'waiting') {
    return { status: 'not-ready' }
  }

  try {
    removeAbandonedCompactionFiles(dbDir, { includeCurrentPid: true, currentPid: pid })
  } catch (error) {
    console.warn('[agent-session-journal] cleaning stale compaction files failed', error)
  }

  const disk = checkJournalVacuumDiskSpace(dbPath, dbDir, {
    platform,
    statfs: hooks.statfs,
    stat: hooks.stat,
    tempDirectory: hooks.tempDirectory
  })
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

  const compactPath = journalDomainCompactionTempPath(dbPath, pid)
  let exclusiveAcquired = false
  let liveDbClosed = false

  try {
    tryFoldJournalTextTails(db)
    db.pragma('busy_timeout = 0')
    db.pragma('main.locking_mode = EXCLUSIVE')
    try {
      db.exec('BEGIN EXCLUSIVE')
      db.exec('COMMIT')
      exclusiveAcquired = true
    } catch (error) {
      restoreLiveConnectionLockingMode(db)
      if (isBusySqliteError(error)) {
        return { status: 'busy', reason: 'external-connection-open' }
      }
      throw error
    }

    const journalMode = String(db.pragma('journal_mode', { simple: true })).toLowerCase()
    const checkpoint = db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get()
    const busy = Number(checkpoint?.busy ?? 1)
    const logFrames = Number(checkpoint?.log ?? -1)
    const checkpointedFrames = Number(checkpoint?.checkpointed ?? -1)
    if (
      busy !== 0 ||
      (journalMode === 'wal' && (logFrames < 0 || logFrames !== checkpointedFrames))
    ) {
      restoreLiveConnectionLockingMode(db)
      exclusiveAcquired = false
      return { status: 'busy', reason: 'wal-checkpoint-incomplete' }
    }

    const beforeBytes = statSync(dbPath).size
    const expectedCounts = readJournalParityCounts(db)
    removeDatabaseWithSidecars(compactPath)
    db.pragma('auto_vacuum = INCREMENTAL')
    db.prepare('VACUUM INTO ?').run(compactPath)
    hooks.onAfterVacuum?.(compactPath)
    stampAndVerifyCompactedCopy(compactPath, expectedCounts, String(now))
    hardenSqliteDatabaseFiles(compactPath)
    fsyncFile(compactPath)
    fsyncDirectory(dbDir, platform)
    hooks.onBeforeSwap?.(compactPath, dbPath)
    const swapStartedAt = performance.now()
    closeLiveDb()
    liveDbClosed = true
    exclusiveAcquired = false
    swapCompactedJournalFile(compactPath, dbPath, dbDir, hooks)
    return {
      status: 'compacted',
      beforeBytes,
      afterBytes: statSync(dbPath).size,
      durationMs: performance.now() - startedAt,
      swapMs: performance.now() - swapStartedAt
    }
  } catch (error) {
    if (!liveDbClosed && exclusiveAcquired) {
      restoreLiveConnectionLockingMode(db)
    }
    try {
      removeDatabaseWithSidecars(compactPath)
    } catch (cleanupError) {
      console.warn('[agent-session-journal] removing failed compaction copy failed', cleanupError)
    }
    throw error
  }
}
