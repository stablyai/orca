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
import { dirname } from 'node:path'
import {
  fsyncDirectory,
  fsyncFile,
  removeDatabaseWithSidecars
} from './journal-domain-vacuum-files'
import {
  JOURNAL_PENDING_COMPACT_FILE,
  JOURNAL_PENDING_MANIFEST_FILE,
  journalDomainPendingCompactPath,
  journalDomainPendingManifestPath,
  type JournalDatabaseFileRevision,
  type JournalDatabaseLogicalRevision,
  type JournalDatabaseStatRevision,
  type JournalPendingVacuumSwapManifest
} from './journal-domain-vacuum-paths'

export {
  JOURNAL_PENDING_COMPACT_FILE,
  JOURNAL_PENDING_MANIFEST_FILE,
  journalDomainPendingCompactPath,
  journalDomainPendingManifestPath,
  type JournalDatabaseFileRevision,
  type JournalDatabaseLogicalRevision,
  type JournalDatabaseStatRevision,
  type JournalPendingVacuumSwapManifest
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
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

/** Reads stat-only file metadata without opening/closing any fd (safe while holding POSIX fcntl locks). */
export function readDatabaseStatRevision(dbPath: string): {
  revision: JournalDatabaseStatRevision
  walSize: number
  hasRollbackJournal: boolean
} | null {
  try {
    const st = lstatSync(dbPath, { bigint: true })
    if (!st.isFile()) {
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
        ctimeNs: String(st.ctimeNs)
      },
      walSize,
      hasRollbackJournal: existsSync(`${dbPath}-journal`)
    }
  } catch {
    return null
  }
}

export function readDatabaseFileRevision(dbPath: string): {
  revision: JournalDatabaseFileRevision
  walSize: number
  hasRollbackJournal: boolean
} | null {
  const statRev = readDatabaseStatRevision(dbPath)
  if (!statRev) {
    return null
  }
  const changeCounter = readSqliteFileChangeCounter(dbPath)
  if (changeCounter === null) {
    return null
  }
  return {
    revision: { ...statRev.revision, changeCounter },
    walSize: statRev.walSize,
    hasRollbackJournal: statRev.hasRollbackJournal
  }
}

export function statRevisionsEqual(
  a: JournalDatabaseStatRevision,
  b: JournalDatabaseStatRevision
): boolean {
  return (
    a.dev === b.dev &&
    a.ino === b.ino &&
    a.size === b.size &&
    a.mtimeNs === b.mtimeNs &&
    a.ctimeNs === b.ctimeNs
  )
}

export function fileRevisionsEqual(
  a: JournalDatabaseFileRevision,
  b: JournalDatabaseFileRevision
): boolean {
  return statRevisionsEqual(a, b) && a.changeCounter === b.changeCounter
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
    const parsed: unknown = JSON.parse(readFileSync(manifestPath, 'utf8'))
    if (!isRecord(parsed)) {
      return null
    }
    const fr = parsed.fileRevision
    const lr = parsed.logicalRevision
    if (
      parsed.version !== 1 ||
      parsed.compactFile !== JOURNAL_PENDING_COMPACT_FILE ||
      typeof parsed.doneStamp !== 'string' ||
      typeof parsed.compactSize !== 'number' ||
      typeof parsed.beforeBytes !== 'number' ||
      !isRecord(fr) ||
      !isRecord(lr) ||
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
    return {
      version: 1,
      compactFile: JOURNAL_PENDING_COMPACT_FILE,
      doneStamp: parsed.doneStamp,
      compactSize: parsed.compactSize,
      beforeBytes: parsed.beforeBytes,
      fileRevision: {
        dev: fr.dev,
        ino: fr.ino,
        size: fr.size,
        mtimeNs: fr.mtimeNs,
        ctimeNs: fr.ctimeNs,
        changeCounter: fr.changeCounter
      },
      logicalRevision: {
        maxItemRowId: lr.maxItemRowId,
        maxRecordRowId: lr.maxRecordRowId,
        maxChatRowId: lr.maxChatRowId,
        maxEventRowId: lr.maxEventRowId,
        maxMetaRowId: lr.maxMetaRowId
      }
    }
  } catch {
    return null
  }
}

export function removePendingSwapArtifacts(dbPath: string): void {
  rmSync(journalDomainPendingManifestPath(dbPath), { force: true })
  rmSync(`${journalDomainPendingManifestPath(dbPath)}.tmp`, { force: true })
  removeDatabaseWithSidecars(journalDomainPendingCompactPath(dbPath))
}
