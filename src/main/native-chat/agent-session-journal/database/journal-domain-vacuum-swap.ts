import { existsSync, renameSync, rmSync, statSync, unlinkSync } from 'node:fs'
import { dirname } from 'node:path'
import Database from '../../../sqlite/sync-database'
import {
  cleanupEmptyWalSidecars,
  fsyncDirectory,
  journalDomainCompactionBackupPath,
  unlinkIfPresent,
  type JournalVacuumFileSwapHooks
} from './journal-domain-vacuum-files'
import {
  fileRevisionsEqual,
  journalDomainPendingCompactPath,
  journalDomainPendingManifestPath,
  readDatabaseFileRevision,
  readPendingSwapManifest,
  removePendingSwapArtifacts,
  type JournalPendingVacuumSwapManifest
} from './journal-domain-vacuum-manifest'
import {
  hasCompactedDatabaseMarker,
  logicalRevisionsEqual,
  readJournalLogicalRevision,
  readJournalLogicalRevisionImmutable
} from './journal-domain-vacuum-verify'

export type JournalPendingSwapApplyResult =
  | { status: 'none' }
  | { status: 'swapped'; beforeBytes: number; afterBytes: number; swapMs: number }
  | { status: 'discarded'; reason: string }

function swapCompactedJournalWindows(
  compactPath: string,
  dbPath: string,
  hooks: JournalVacuumFileSwapHooks
): void {
  const rename = hooks.rename ?? renameSync
  const unlink = hooks.unlink ?? unlinkSync
  const walPath = `${dbPath}-wal`
  if (existsSync(walPath) && statSync(walPath).size !== 0) {
    throw new Error('refusing to swap journal while uncheckpointed WAL is non-empty')
  }
  try {
    // MoveFileExW(MOVEFILE_REPLACE_EXISTING) keeps dbPath continuously present across crashes.
    rename(compactPath, dbPath)
    cleanupEmptyWalSidecars(dbPath, unlink)
    return
  } catch (directError) {
    if (!(directError instanceof Error && 'code' in directError && directError.code === 'EEXIST')) {
      throw directError
    }
  }
  const bakPath = journalDomainCompactionBackupPath(dbPath)
  if (existsSync(bakPath)) {
    if (!hooks.verifyBeforeRemovingBackup?.(dbPath)) {
      throw new Error('refusing to overwrite unverified existing swap backup')
    }
    unlinkIfPresent(bakPath, unlink)
  }
  rename(dbPath, bakPath)
  hooks.onAfterWindowsBackup?.(bakPath, compactPath, dbPath)
  try {
    rename(compactPath, dbPath)
  } catch (swapError) {
    try {
      if (!existsSync(dbPath) && existsSync(bakPath)) {
        rename(bakPath, dbPath)
      }
    } catch (rollbackError) {
      console.warn(
        '[agent-session-journal] swap rollback failed; .bak kept for recovery',
        rollbackError
      )
    }
    throw swapError
  }
  cleanupEmptyWalSidecars(dbPath, unlink)
  try {
    unlinkIfPresent(bakPath, unlink)
  } catch (error) {
    console.warn('[agent-session-journal] removing swap backup after commit failed', error)
  }
}

function applyPosixExclusiveSwap(
  dbPath: string,
  pendingPath: string,
  manifestPath: string,
  manifest: JournalPendingVacuumSwapManifest,
  hooks: JournalVacuumFileSwapHooks,
  startedAt: number
): JournalPendingSwapApplyResult {
  const rename = hooks.rename ?? renameSync
  const platform = hooks.platform ?? process.platform
  let lockDb: Database.Database | undefined
  let inTx = false
  try {
    lockDb = new Database(dbPath)
    lockDb.pragma('busy_timeout = 0')
    lockDb.pragma('locking_mode = EXCLUSIVE')
    lockDb.exec('BEGIN EXCLUSIVE')
    inTx = true
  } catch {
    if (lockDb) {
      try {
        lockDb.close()
      } catch {
        /* ignore close failure on busy handle */
      }
    }
    removePendingSwapArtifacts(dbPath)
    return { status: 'discarded', reason: 'database-busy' }
  }

  let swapped = false
  try {
    const lockedFile = readDatabaseFileRevision(dbPath)
    if (
      !lockedFile ||
      lockedFile.walSize !== 0 ||
      lockedFile.hasRollbackJournal ||
      !fileRevisionsEqual(lockedFile.revision, manifest.fileRevision)
    ) {
      return { status: 'discarded', reason: 'file-revision-changed' }
    }
    const currentLogical = readJournalLogicalRevision(lockDb)
    if (!logicalRevisionsEqual(currentLogical, manifest.logicalRevision)) {
      return { status: 'discarded', reason: 'logical-revision-changed' }
    }
    rename(pendingPath, dbPath)
    fsyncDirectory(dirname(dbPath), platform)
    rmSync(manifestPath, { force: true })
    swapped = true
  } finally {
    if (inTx) {
      try {
        lockDb.exec('ROLLBACK')
      } catch {
        /* ignore rollback failure */
      }
    }
    try {
      lockDb.close()
    } catch {
      /* ignore close failure */
    }
    if (!swapped) {
      removePendingSwapArtifacts(dbPath)
    } else {
      cleanupEmptyWalSidecars(dbPath, hooks.unlink)
    }
  }
  return {
    status: 'swapped',
    beforeBytes: manifest.beforeBytes,
    afterBytes: statSync(dbPath).size,
    swapMs: performance.now() - startedAt
  }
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
  const pendingPath = journalDomainPendingCompactPath(dbPath)
  if (!existsSync(manifestPath)) {
    if (existsSync(pendingPath)) {
      removePendingSwapArtifacts(dbPath)
    }
    return { status: 'none' }
  }
  const manifest = readPendingSwapManifest(dbPath)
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

  const startedAt = performance.now()
  const platform = hooks.platform ?? process.platform
  if (platform !== 'win32') {
    try {
      return applyPosixExclusiveSwap(dbPath, pendingPath, manifestPath, manifest, hooks, startedAt)
    } catch (error) {
      removePendingSwapArtifacts(dbPath)
      console.warn(
        '[agent-session-journal] pending DB compaction swap failed; keeping live DB',
        error
      )
      return { status: 'discarded', reason: 'swap-failed' }
    }
  }

  const currentLogical = readJournalLogicalRevisionImmutable(dbPath)
  if (!currentLogical || !logicalRevisionsEqual(currentLogical, manifest.logicalRevision)) {
    removePendingSwapArtifacts(dbPath)
    return { status: 'discarded', reason: 'logical-revision-changed' }
  }

  try {
    swapCompactedJournalWindows(pendingPath, dbPath, {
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
