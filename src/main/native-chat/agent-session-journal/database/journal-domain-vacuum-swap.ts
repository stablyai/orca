import type { BigIntStats } from 'node:fs'
import { link, lstat, rename } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import Database from '../../../sqlite/sync-database'
import { isTransientSqliteContention } from '../../../sqlite/sqlite-read-failure'
import { readPendingSwapManifest } from './journal-domain-vacuum-manifest'
import type {
  JournalDatabaseLogicalRevision,
  JournalDatabaseStatRevision,
  JournalPendingSwapApplyResult,
  JournalPendingVacuumSwapManifest
} from './journal-domain-vacuum-paths'
import {
  claimJournalVacuumRun,
  matchesJournalVacuumDirectory,
  openJournalCompactionDirectory,
  RETIRED_JOURNAL_FILE,
  sameFileIdentity,
  type JournalVacuumRun
} from './journal-vacuum-artifacts'

async function optionalStat(path: string) {
  try {
    return await lstat(path, { bigint: true })
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return undefined
    }
    throw error
  }
}

function statRevision(info: BigIntStats): JournalDatabaseStatRevision {
  return {
    dev: String(info.dev),
    ino: String(info.ino),
    size: String(info.size),
    mtimeNs: String(info.mtimeNs),
    ctimeNs: String(info.ctimeNs)
  }
}

function sameRevision(
  actual: JournalDatabaseStatRevision,
  expected: JournalDatabaseStatRevision
): boolean {
  return (
    actual.dev === expected.dev &&
    actual.ino === expected.ino &&
    actual.size === expected.size &&
    actual.mtimeNs === expected.mtimeNs &&
    actual.ctimeNs === expected.ctimeNs
  )
}

/** Never close a raw descriptor to a DB inode while SQLite holds process-wide POSIX locks. */
export async function readJournalDatabaseStatRevision(
  dbPath: string
): Promise<JournalDatabaseStatRevision | undefined> {
  const first = await optionalStat(dbPath)
  if (!first?.isFile()) {
    return
  }
  const wal = await optionalStat(`${dbPath}-wal`)
  if ((wal && (!wal.isFile() || wal.size !== 0n)) || (await optionalStat(`${dbPath}-journal`))) {
    return
  }
  const last = await optionalStat(dbPath)
  const revision = statRevision(first)
  return last?.isFile() && sameRevision(revision, statRevision(last)) ? revision : undefined
}

function matchesLogicalRevision(
  db: Database.Database,
  expected: JournalDatabaseLogicalRevision
): boolean {
  const lastRow = (table: string) =>
    Number(db.prepare(`SELECT MAX(rowid) AS latest FROM ${table}`).get()?.latest ?? 0)
  return (
    lastRow('journal_items') === expected.maxItemRowId &&
    lastRow('agent_session_records') === expected.maxRecordRowId &&
    lastRow('journal_chat_state') === expected.maxChatRowId &&
    lastRow('journal_events') === expected.maxEventRowId &&
    lastRow('agent_session_store_meta') === expected.maxMetaRowId
  )
}

async function replaceJournal(
  dbPath: string,
  run: JournalVacuumRun,
  manifest: JournalPendingVacuumSwapManifest,
  replace: typeof rename
): Promise<JournalPendingSwapApplyResult> {
  const startedAt = performance.now()
  const statePath = dirname(dbPath)
  const state = await openJournalCompactionDirectory(statePath)
  const source = await openJournalCompactionDirectory(run.directory).catch(
    async (error: unknown) => {
      await state.close()
      throw error
    }
  )
  let db: Database.Database | undefined
  let renamed = false
  try {
    const stateIdentity = await state.stat({ bigint: true })
    const staged = await optionalStat(run.compactPath)
    if (
      !sameFileIdentity(run.identity, await source.stat({ bigint: true })) ||
      !staged?.isFile() ||
      staged.size !== BigInt(manifest.compactSize) ||
      (await optionalStat(`${run.compactPath}-wal`)) ||
      (await optionalStat(`${run.compactPath}-journal`))
    ) {
      return { status: 'discarded', reason: 'invalid-compact-file' }
    }
    const preflight = await readJournalDatabaseStatRevision(dbPath)
    if (!preflight || !sameRevision(preflight, manifest.fileRevision)) {
      return { status: 'discarded', reason: 'file-revision-changed' }
    }
    db = new Database(dbPath, { fileMustExist: true, timeout: 0 })
    db.exec('PRAGMA busy_timeout = 0; PRAGMA locking_mode = EXCLUSIVE')
    db.exec('BEGIN EXCLUSIVE')
    const revision = await readJournalDatabaseStatRevision(dbPath)
    if (!revision || !sameRevision(revision, manifest.fileRevision)) {
      return { status: 'discarded', reason: 'file-revision-changed' }
    }
    if (!matchesLogicalRevision(db, manifest.logicalRevision)) {
      return { status: 'discarded', reason: 'logical-revision-changed' }
    }
    if (await optionalStat(`${dbPath}-shm`)) {
      return { status: 'discarded', reason: 'sidecars-present' }
    }
    const retiredPath = join(run.directory, RETIRED_JOURNAL_FILE)
    await link(dbPath, retiredPath)
    const retired = await lstat(retiredPath, { bigint: true })
    if (String(retired.dev) !== revision.dev || String(retired.ino) !== revision.ino) {
      return { status: 'discarded', reason: 'file-revision-changed' }
    }
    await source.sync()
    const root = await openJournalCompactionDirectory(dirname(run.directory))
    try {
      await root.sync()
    } finally {
      await root.close()
    }
    await state.sync()
    if (
      !(await matchesJournalVacuumDirectory(statePath, stateIdentity)) ||
      !(await matchesJournalVacuumDirectory(run.directory, run.identity)) ||
      !sameFileIdentity(retired, await lstat(dbPath, { bigint: true }))
    ) {
      return { status: 'discarded', reason: 'swap-path-changed' }
    }
    // SQLite recognizes the replaced inode at close and skips its WAL checkpoint and unlink.
    await replace(run.compactPath, dbPath)
    renamed = true
    await state.sync()
    await source.sync()
    if (
      !(await matchesJournalVacuumDirectory(statePath, stateIdentity)) ||
      !sameFileIdentity(staged, await lstat(dbPath, { bigint: true }))
    ) {
      return { status: 'unconfirmed', reason: 'swap-path-changed' }
    }
    return {
      status: 'swapped',
      beforeBytes: manifest.beforeBytes,
      afterBytes: manifest.compactSize,
      swapMs: performance.now() - startedAt
    }
  } catch (error) {
    if (renamed) {
      return { status: 'unconfirmed', reason: 'swap-sync-failed' }
    }
    return {
      status: 'discarded',
      reason: isTransientSqliteContention(error) ? 'database-busy' : 'swap-failed'
    }
  } finally {
    try {
      db?.close()
    } catch (error) {
      console.warn('[agent-session-journal] Could not close compaction database', error)
    }
    await Promise.allSettled([state.close(), source.close()])
  }
}

/** Runs on the journal SQL worker before opening the canonical database. */
export async function applyPendingJournalVacuumSwap(
  dbPath: string,
  pending: JournalVacuumRun,
  replace = rename
): Promise<JournalPendingSwapApplyResult> {
  if (process.platform === 'win32') {
    return { status: 'none' }
  }
  const run = await claimJournalVacuumRun(pending, 'swap')
  if (!run) {
    return { status: 'none' }
  }
  try {
    const manifest = await readPendingSwapManifest(run.compactPath)
    return manifest
      ? await replaceJournal(dbPath, run, manifest, replace)
      : { status: 'discarded', reason: 'invalid-manifest' }
  } finally {
    await claimJournalVacuumRun(run, 'retired').catch((error: unknown) => {
      console.warn('[agent-session-journal] Could not retire compaction run', error)
    })
  }
}
