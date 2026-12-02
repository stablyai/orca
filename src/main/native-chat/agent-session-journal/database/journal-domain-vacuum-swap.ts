import { existsSync, linkSync, renameSync, rmSync, statSync, unlinkSync } from 'node:fs'
import { dirname } from 'node:path'
import Database from '../../../sqlite/sync-database'
import {
  cleanupEmptyWalSidecars,
  fsyncDirectory,
  type JournalVacuumFileSwapHooks
} from './journal-domain-vacuum-files'
import {
  fileRevisionsEqual,
  journalDomainPendingCompactPath,
  journalDomainPendingManifestPath,
  readDatabaseFileRevision,
  readDatabaseStatRevision,
  readPendingSwapManifest,
  removePendingSwapArtifacts,
  statRevisionsEqual,
  type JournalPendingVacuumSwapManifest
} from './journal-domain-vacuum-manifest'
import {
  journalDomainCompactionBackupPath,
  journalDomainRetiredCompactPath,
  type JournalPendingSwapApplyResult
} from './journal-domain-vacuum-paths'
import {
  logicalRevisionsEqual,
  readJournalLogicalRevision,
  readJournalLogicalRevisionImmutable
} from './journal-domain-vacuum-verify'

export type { JournalPendingSwapApplyResult }

let retiredSwapSeq = 0

function nextRetiredCompactPath(dbPath: string): string {
  return journalDomainRetiredCompactPath(dbPath, `${process.pid}-${++retiredSwapSeq}`)
}

function ignoreFailure(fn: () => void): void {
  try {
    fn()
  } catch {
    /* Best-effort cleanup on non-critical handle/path teardown. */
  }
}

function removePendingSwapBestEffort(dbPath: string): void {
  try {
    removePendingSwapArtifacts(dbPath)
  } catch (error) {
    console.warn(
      '[agent-session-journal] removing disposable pending compaction copy failed',
      error
    )
  }
}

function hasLiveWalOrRollback(dbPath: string): boolean {
  const walPath = `${dbPath}-wal`
  return (existsSync(walPath) && statSync(walPath).size !== 0) || existsSync(`${dbPath}-journal`)
}

/**
 * Windows swap: isolates `dbPath -> backupPath` first (which fails closed with EBUSY/EACCES if
 * another process holds `dbPath`), re-verifies the isolated backup against the manifest so a late
 * external commit is rolled back intact instead of overwritten, then commits `pendingPath -> dbPath`
 * and retires the old file for async post-open unlink.
 */
function applyWindowsSwap(
  dbPath: string,
  pendingPath: string,
  manifestPath: string,
  manifest: JournalPendingVacuumSwapManifest,
  hooks: JournalVacuumFileSwapHooks,
  startedAt: number
): JournalPendingSwapApplyResult {
  const rename = hooks.rename ?? renameSync
  const unlink = hooks.unlink ?? unlinkSync
  if (hasLiveWalOrRollback(dbPath)) {
    removePendingSwapBestEffort(dbPath)
    return { status: 'discarded', reason: 'file-revision-changed' }
  }
  const backupPath = journalDomainCompactionBackupPath(dbPath)
  rmSync(backupPath, { force: true })
  try {
    rename(dbPath, backupPath)
  } catch (error) {
    removePendingSwapBestEffort(dbPath)
    console.warn(
      '[agent-session-journal] pending DB compaction swap failed; keeping live DB',
      error
    )
    return { status: 'discarded', reason: 'swap-failed' }
  }

  const restoreBackup = (context: string): void => {
    try {
      if (!existsSync(dbPath) && existsSync(backupPath)) {
        rename(backupPath, dbPath)
      }
    } catch (error) {
      console.warn(`[agent-session-journal] restoring backup after ${context} failed`, error)
    }
  }

  const backupFile = readDatabaseFileRevision(backupPath)
  const backupLogical = readJournalLogicalRevisionImmutable(backupPath)
  const isolatedUnchanged =
    !existsSync(dbPath) &&
    !hasLiveWalOrRollback(dbPath) &&
    backupFile !== null &&
    backupFile.revision.size === manifest.fileRevision.size &&
    backupFile.revision.mtimeNs === manifest.fileRevision.mtimeNs &&
    backupFile.revision.changeCounter === manifest.fileRevision.changeCounter &&
    backupLogical !== null &&
    logicalRevisionsEqual(backupLogical, manifest.logicalRevision)
  if (!isolatedUnchanged) {
    restoreBackup('stale Windows swap')
    removePendingSwapBestEffort(dbPath)
    return { status: 'discarded', reason: 'file-revision-changed' }
  }

  try {
    rename(pendingPath, dbPath)
  } catch (error) {
    restoreBackup('failed Windows swap')
    removePendingSwapBestEffort(dbPath)
    console.warn(
      '[agent-session-journal] pending DB compaction swap failed; keeping live DB',
      error
    )
    return { status: 'discarded', reason: 'swap-failed' }
  }

  try {
    rmSync(manifestPath, { force: true })
  } catch (error) {
    console.warn('[agent-session-journal] removing swap manifest after commit failed', error)
  }
  try {
    rename(backupPath, nextRetiredCompactPath(dbPath))
  } catch {
    try {
      rmSync(backupPath, { force: true })
    } catch (error) {
      console.warn('[agent-session-journal] retiring previous Windows backup failed', error)
    }
  }
  cleanupEmptyWalSidecars(dbPath, unlink)
  return {
    status: 'swapped',
    beforeBytes: manifest.beforeBytes,
    afterBytes: statSync(dbPath).size,
    swapMs: performance.now() - startedAt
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
      ignoreFailure(() => lockDb?.close())
    }
    removePendingSwapBestEffort(dbPath)
    return { status: 'discarded', reason: 'database-busy' }
  }

  let swapped = false
  let retiredPath: string | undefined
  try {
    // Use lstat-only revision inside BEGIN EXCLUSIVE: opening/closing any fd to dbPath on POSIX
    // would release the process's fcntl locks, dropping SQLite's exclusive lock before rename.
    const lockedStat = readDatabaseStatRevision(dbPath)
    if (
      !lockedStat ||
      lockedStat.walSize !== 0 ||
      lockedStat.hasRollbackJournal ||
      !statRevisionsEqual(lockedStat.revision, manifest.fileRevision)
    ) {
      return { status: 'discarded', reason: 'file-revision-changed' }
    }
    const currentLogical = readJournalLogicalRevision(lockDb)
    if (!logicalRevisionsEqual(currentLogical, manifest.logicalRevision)) {
      return { status: 'discarded', reason: 'logical-revision-changed' }
    }
    // Keep a hardlink to the old inode so lockDb.close() avoids synchronous COW extent eviction.
    const candidateRetired = nextRetiredCompactPath(dbPath)
    ignoreFailure(() => {
      linkSync(dbPath, candidateRetired)
      retiredPath = candidateRetired
    })
    rename(pendingPath, dbPath)
    fsyncDirectory(dirname(dbPath), platform)
    rmSync(manifestPath, { force: true })
    swapped = true
  } finally {
    if (inTx) {
      ignoreFailure(() => lockDb?.exec('ROLLBACK'))
    }
    ignoreFailure(() => lockDb?.close())
    if (!swapped) {
      if (retiredPath) {
        const toRemove = retiredPath
        ignoreFailure(() => rmSync(toRemove, { force: true }))
      }
      removePendingSwapBestEffort(dbPath)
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
      removePendingSwapBestEffort(dbPath)
    }
    return { status: 'none' }
  }
  const manifest = readPendingSwapManifest(dbPath)
  if (!manifest || !existsSync(pendingPath) || !existsSync(dbPath)) {
    removePendingSwapBestEffort(dbPath)
    return { status: 'discarded', reason: 'invalid-manifest-or-missing-file' }
  }
  try {
    if (statSync(pendingPath).size !== manifest.compactSize) {
      removePendingSwapBestEffort(dbPath)
      return { status: 'discarded', reason: 'compact-size-mismatch' }
    }
  } catch {
    removePendingSwapBestEffort(dbPath)
    return { status: 'discarded', reason: 'compact-stat-failed' }
  }

  const currentFile = readDatabaseFileRevision(dbPath)
  if (
    !currentFile ||
    currentFile.walSize !== 0 ||
    currentFile.hasRollbackJournal ||
    !fileRevisionsEqual(currentFile.revision, manifest.fileRevision)
  ) {
    removePendingSwapBestEffort(dbPath)
    return { status: 'discarded', reason: 'file-revision-changed' }
  }

  const startedAt = performance.now()
  const platform = hooks.platform ?? process.platform
  if (platform !== 'win32') {
    try {
      return applyPosixExclusiveSwap(dbPath, pendingPath, manifestPath, manifest, hooks, startedAt)
    } catch (error) {
      removePendingSwapBestEffort(dbPath)
      console.warn(
        '[agent-session-journal] pending DB compaction swap failed; keeping live DB',
        error
      )
      return { status: 'discarded', reason: 'swap-failed' }
    }
  }

  const currentLogical = readJournalLogicalRevisionImmutable(dbPath)
  if (!currentLogical || !logicalRevisionsEqual(currentLogical, manifest.logicalRevision)) {
    removePendingSwapBestEffort(dbPath)
    return { status: 'discarded', reason: 'logical-revision-changed' }
  }
  return applyWindowsSwap(dbPath, pendingPath, manifestPath, manifest, hooks, startedAt)
}
