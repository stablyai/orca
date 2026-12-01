import {
  closeSync,
  existsSync,
  lstatSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { dirname, join } from 'node:path'
import {
  fsyncDirectory,
  fsyncFile,
  removeDatabaseWithSidecars
} from './journal-domain-vacuum-files'

export const JOURNAL_PENDING_COMPACT_FILE = '.journal-domain-compact-pending.db'
export const JOURNAL_PENDING_MANIFEST_FILE = '.journal-domain-compact-pending.json'

export type JournalDatabaseFileRevision = {
  dev: string
  ino: string
  size: string
  mtimeNs: string
  ctimeNs: string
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

export function journalDomainPendingCompactPath(dbPath: string): string {
  return join(dirname(dbPath), JOURNAL_PENDING_COMPACT_FILE)
}

export function journalDomainPendingManifestPath(dbPath: string): string {
  return join(dirname(dbPath), JOURNAL_PENDING_MANIFEST_FILE)
}

/** O(1) read of SQLite header bytes 24..27 (`file_change_counter`) without opening SQLite. */
export function readSqliteFileChangeCounter(dbPath: string): number | null {
  let fd: number | undefined
  try {
    fd = openSync(dbPath, 'r')
    const buf = Buffer.alloc(4)
    return readSync(fd, buf, 0, 4, 24) === 4 ? buf.readUInt32BE(0) : null
  } catch {
    return null
  } finally {
    if (fd !== undefined) {
      closeSync(fd)
    }
  }
}

export function readDatabaseFileRevision(dbPath: string): {
  revision: JournalDatabaseFileRevision
  walSize: number
  hasRollbackJournal: boolean
} | null {
  try {
    const st = lstatSync(dbPath, { bigint: true })
    if (!st.isFile()) {
      return null
    }
    const changeCounter = readSqliteFileChangeCounter(dbPath)
    if (changeCounter === null) {
      return null
    }
    const walPath = `${dbPath}-wal`
    let walSize = 0
    if (existsSync(walPath)) {
      walSize = Number(lstatSync(walPath, { bigint: true }).size)
    }
    return {
      revision: {
        dev: String(st.dev),
        ino: String(st.ino),
        size: String(st.size),
        mtimeNs: String(st.mtimeNs),
        ctimeNs: String(st.ctimeNs),
        changeCounter
      },
      walSize,
      hasRollbackJournal: existsSync(`${dbPath}-journal`)
    }
  } catch {
    return null
  }
}

export function fileRevisionsEqual(
  a: JournalDatabaseFileRevision,
  b: JournalDatabaseFileRevision
): boolean {
  return (
    a.dev === b.dev &&
    a.ino === b.ino &&
    a.size === b.size &&
    a.mtimeNs === b.mtimeNs &&
    a.ctimeNs === b.ctimeNs &&
    a.changeCounter === b.changeCounter
  )
}

export function writePendingSwapManifest(
  dbPath: string,
  manifest: JournalPendingVacuumSwapManifest,
  platform = process.platform
): void {
  const manifestPath = journalDomainPendingManifestPath(dbPath)
  const tmpPath = `${manifestPath}.tmp`
  writeFileSync(tmpPath, JSON.stringify(manifest), { mode: 0o600 })
  fsyncFile(tmpPath)
  renameSync(tmpPath, manifestPath)
  fsyncDirectory(dirname(dbPath), platform)
}

export function readPendingSwapManifest(dbPath: string): JournalPendingVacuumSwapManifest | null {
  const manifestPath = journalDomainPendingManifestPath(dbPath)
  if (!existsSync(manifestPath)) {
    return null
  }
  try {
    const parsed = JSON.parse(readFileSync(manifestPath, 'utf8')) as Record<string, unknown>
    const fr = parsed.fileRevision as Record<string, unknown> | undefined
    const lr = parsed.logicalRevision as Record<string, unknown> | undefined
    if (
      parsed.version !== 1 ||
      parsed.compactFile !== JOURNAL_PENDING_COMPACT_FILE ||
      typeof parsed.doneStamp !== 'string' ||
      typeof parsed.compactSize !== 'number' ||
      typeof parsed.beforeBytes !== 'number' ||
      !fr ||
      !lr ||
      typeof fr.dev !== 'string' ||
      typeof fr.ino !== 'string' ||
      typeof fr.size !== 'string' ||
      typeof fr.mtimeNs !== 'string' ||
      typeof fr.ctimeNs !== 'string' ||
      typeof fr.changeCounter !== 'number' ||
      typeof lr.maxItemRowId !== 'number' ||
      typeof lr.maxRecordRowId !== 'number' ||
      typeof lr.maxChatRowId !== 'number' ||
      typeof lr.maxEventRowId !== 'number' ||
      typeof lr.maxMetaRowId !== 'number'
    ) {
      return null
    }
    return parsed as unknown as JournalPendingVacuumSwapManifest
  } catch {
    return null
  }
}

export function removePendingSwapArtifacts(dbPath: string): void {
  rmSync(journalDomainPendingManifestPath(dbPath), { force: true })
  rmSync(`${journalDomainPendingManifestPath(dbPath)}.tmp`, { force: true })
  removeDatabaseWithSidecars(journalDomainPendingCompactPath(dbPath))
}
