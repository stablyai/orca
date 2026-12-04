import { randomUUID } from 'node:crypto'
import { constants as fsConstants, type BigIntStats } from 'node:fs'
import { lstat, open, rename, rm } from 'node:fs/promises'
import { dirname } from 'node:path'
import { fsyncDirectory, removeDatabaseWithSidecars } from './journal-domain-vacuum-files'
import {
  JOURNAL_PENDING_COMPACT_FILE,
  journalDomainPendingCompactPath,
  journalDomainPendingManifestPath,
  type JournalDatabaseFileRevision,
  type JournalDatabaseStatRevision,
  type JournalPendingVacuumSwapManifest
} from './journal-domain-vacuum-paths'

const MAX_MANIFEST_BYTES = 8192

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const READ_REGULAR_FILE = fsConstants.O_RDONLY | fsConstants.O_NONBLOCK | fsConstants.O_NOFOLLOW

function statRevision(stat: BigIntStats): JournalDatabaseStatRevision {
  return {
    dev: String(stat.dev),
    ino: String(stat.ino),
    size: String(stat.size),
    mtimeNs: String(stat.mtimeNs),
    ctimeNs: String(stat.ctimeNs)
  }
}

async function statIfPresent(path: string): Promise<BigIntStats | null> {
  try {
    return await lstat(path, { bigint: true })
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return null
    }
    throw error
  }
}

type JournalRevision<T> = { revision: T; walSize: number; hasRollbackJournal: boolean }

/** Does not open or close a descriptor, which could release the process's POSIX SQLite locks. */
export async function readDatabaseStatRevision(
  dbPath: string
): Promise<JournalRevision<JournalDatabaseStatRevision> | null> {
  try {
    const main = await lstat(dbPath, { bigint: true })
    if (!main.isFile()) {
      return null
    }
    const [wal, rollback] = await Promise.all([
      statIfPresent(`${dbPath}-wal`),
      statIfPresent(`${dbPath}-journal`)
    ])
    return {
      revision: statRevision(main),
      walSize: Number(wal?.size ?? 0n),
      hasRollbackJournal: rollback !== null
    }
  } catch {
    return null
  }
}

/** Read the SQLite header only before this process has a database connection. */
export async function readDatabaseFileRevision(
  dbPath: string
): Promise<JournalRevision<JournalDatabaseFileRevision> | null> {
  try {
    const file = await open(dbPath, READ_REGULAR_FILE)
    try {
      const initial = await file.stat({ bigint: true })
      if (!initial.isFile()) {
        return null
      }
      const bytes = Buffer.alloc(4)
      const { bytesRead } = await file.read(bytes, 0, bytes.length, 24)
      const final = await readDatabaseStatRevision(dbPath)
      if (
        bytesRead !== bytes.length ||
        !final ||
        !statRevisionsEqual(statRevision(initial), final.revision)
      ) {
        return null
      }
      return {
        ...final,
        revision: { ...final.revision, changeCounter: bytes.readUInt32BE(0) }
      }
    } finally {
      await file.close()
    }
  } catch {
    return null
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

export async function writePendingSwapManifest(
  dbPath: string,
  manifest: JournalPendingVacuumSwapManifest,
  platform = process.platform
): Promise<void> {
  const contents = JSON.stringify(manifest)
  if (Buffer.byteLength(contents) > MAX_MANIFEST_BYTES) {
    throw new Error('Journal compaction manifest is too large')
  }
  const manifestPath = journalDomainPendingManifestPath(dbPath)
  const tmpPath = `${manifestPath}.${process.pid}.${randomUUID()}.tmp`
  const file = await open(tmpPath, 'wx', 0o600)
  try {
    try {
      await file.writeFile(contents)
      await file.sync()
    } finally {
      await file.close()
    }
    await rename(tmpPath, manifestPath)
  } catch (error) {
    await rm(tmpPath, { force: true })
    throw error
  }
  await fsyncDirectory(dirname(dbPath), platform)
}

export async function readPendingSwapManifest(
  dbPath: string
): Promise<JournalPendingVacuumSwapManifest | null> {
  try {
    const file = await open(journalDomainPendingManifestPath(dbPath), READ_REGULAR_FILE)
    let parsed: unknown
    try {
      const info = await file.stat()
      if (!info.isFile() || info.size > MAX_MANIFEST_BYTES) {
        return null
      }
      const buffer = Buffer.alloc(MAX_MANIFEST_BYTES + 1)
      const { bytesRead } = await file.read(buffer, 0, buffer.length, 0)
      if (bytesRead !== info.size) {
        return null
      }
      parsed = JSON.parse(buffer.toString('utf8', 0, bytesRead))
    } finally {
      await file.close()
    }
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

export async function removePendingSwapArtifacts(dbPath: string): Promise<void> {
  await rm(journalDomainPendingManifestPath(dbPath), { force: true })
  await removeDatabaseWithSidecars(journalDomainPendingCompactPath(dbPath))
}
