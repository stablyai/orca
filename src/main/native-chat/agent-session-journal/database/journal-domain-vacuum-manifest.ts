import { constants as fsConstants } from 'node:fs'
import { open } from 'node:fs/promises'
import {
  JOURNAL_PENDING_COMPACT_FILE,
  journalDomainPendingManifestPath,
  type JournalPendingVacuumSwapManifest
} from './journal-domain-vacuum-paths'

const MAX_MANIFEST_BYTES = 8192
const READ_REGULAR_FILE = fsConstants.O_RDONLY | fsConstants.O_NONBLOCK | fsConstants.O_NOFOLLOW

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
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
