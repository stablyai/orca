// The sidecar persists before deletion without waiting for batched profile writes or entering profile exports.
import { randomUUID } from 'node:crypto'
import { open, readFile, rm } from 'node:fs/promises'
import { syncDirectory } from '../../filesystem/durable-file-write'
import {
  readSidecarSnapshot,
  sidecarSnapshotFile,
  withSidecarSnapshotQueue,
  writeSidecarSnapshot
} from '../../filesystem/sidecar-snapshot-file'
import { getErrorCode } from '../../git/worktrees/worktree-operation-options'
import {
  WORKTREE_REMOVAL_RECORDS_VERSION,
  encodeWorktreeRemovalJournalOperations,
  isRecordValue,
  parseJournalId,
  parseWorktreeRemovalJournalEntry,
  parseWorktreeRemovalRecord,
  type PersistedWorktreeRemovalRecords,
  type WorktreeRemovalFailure,
  type WorktreeRemovalJournalOperation,
  type WorktreeRemovalRecord
} from './worktree-removal-record-codec'

export type { WorktreeRemovalFailure, WorktreeRemovalJournalOperation, WorktreeRemovalRecord }

const RECORDS_FILE_NAME = 'orca-worktree-removals.json'
const JOURNAL_FILE_NAME = 'orca-worktree-removals.jsonl'
export const WORKTREE_REMOVAL_JOURNAL_COMPACT_MIN_ENTRIES = 64

export type WorktreeRemovalJournalCompaction = {
  liveCount: () => number
  records: () => WorktreeRemovalRecord[]
}

type JournalState = {
  journalId: string | undefined
  entryCount: number
  fileExists: boolean
}

const journalStates = new Map<string, JournalState>()

export function worktreeRemovalRecordsFile(directory: string): string {
  return sidecarSnapshotFile(directory, RECORDS_FILE_NAME)
}

export function worktreeRemovalJournalFile(directory: string): string {
  return sidecarSnapshotFile(directory, JOURNAL_FILE_NAME)
}

export function resetWorktreeRemovalJournalState(directory?: string): void {
  if (directory === undefined) {
    journalStates.clear()
  } else {
    journalStates.delete(directory)
  }
}

async function readSnapshotState(directory: string): Promise<{
  journalId: string | undefined
  removals: WorktreeRemovalRecord[]
}> {
  const parsed = await readSidecarSnapshot(worktreeRemovalRecordsFile(directory))
  if (
    !isRecordValue(parsed) ||
    parsed.version !== WORKTREE_REMOVAL_RECORDS_VERSION ||
    !Array.isArray(parsed.removals)
  ) {
    return { journalId: undefined, removals: [] }
  }
  return {
    journalId: parseJournalId(parsed.journalId),
    removals: parsed.removals.flatMap((entry) => parseWorktreeRemovalRecord(entry) ?? [])
  }
}

async function readJournalBytes(directory: string): Promise<Buffer | null> {
  try {
    return await readFile(worktreeRemovalJournalFile(directory))
  } catch (error) {
    if (getErrorCode(error) === 'ENOENT') {
      return null
    }
    throw error
  }
}

function countCompleteLines(bytes: Buffer, end: number): number {
  let count = 0
  for (let i = 0; i < end; i += 1) {
    if (bytes[i] === 0x0a) {
      count += 1
    }
  }
  return count
}

async function ensureJournalState(directory: string): Promise<JournalState> {
  const existing = journalStates.get(directory)
  if (existing) {
    return existing
  }
  const snapshot = await readSnapshotState(directory)
  const journalFile = worktreeRemovalJournalFile(directory)
  const bytes = await readJournalBytes(directory)
  let entryCount = 0
  let fileExists = false
  if (bytes !== null) {
    fileExists = true
    let completeSize = bytes.length
    if (completeSize > 0 && bytes[completeSize - 1] !== 0x0a) {
      completeSize = bytes.lastIndexOf(0x0a) + 1
      const handle = await open(journalFile, 'r+')
      try {
        await handle.truncate(completeSize)
        await handle.sync()
      } finally {
        await handle.close()
      }
    }
    entryCount = countCompleteLines(bytes, completeSize)
  }
  const state: JournalState = {
    journalId: snapshot.journalId,
    entryCount,
    fileExists
  }
  journalStates.set(directory, state)
  return state
}

function shouldCompactJournal(entryCount: number, liveRecordCount: number): boolean {
  return entryCount >= WORKTREE_REMOVAL_JOURNAL_COMPACT_MIN_ENTRIES && entryCount >= liveRecordCount
}

async function writeCompactedSnapshot(
  directory: string,
  removals: WorktreeRemovalRecord[]
): Promise<void> {
  const nextJournalId = randomUUID()
  await writeSidecarSnapshot(worktreeRemovalRecordsFile(directory), {
    version: WORKTREE_REMOVAL_RECORDS_VERSION,
    journalId: nextJournalId,
    removals
  } satisfies PersistedWorktreeRemovalRecords)
  await rm(worktreeRemovalJournalFile(directory), { force: true })
  await syncDirectory(directory)
  journalStates.set(directory, {
    journalId: nextJournalId,
    entryCount: 0,
    fileExists: false
  })
}

export async function readWorktreeRemovalRecords(
  directory: string
): Promise<WorktreeRemovalRecord[]> {
  const snapshot = await readSnapshotState(directory)
  const records = new Map<string, WorktreeRemovalRecord>()
  for (const record of snapshot.removals) {
    records.set(record.worktreeId, record)
  }
  let bytes: Buffer | null
  try {
    bytes = await readJournalBytes(directory)
  } catch {
    return [...records.values()]
  }
  if (bytes === null || bytes.length === 0) {
    return [...records.values()]
  }
  const lastNewline = bytes.lastIndexOf(0x0a)
  if (lastNewline === -1) {
    return [...records.values()]
  }
  const complete = bytes.subarray(0, lastNewline).toString('utf-8')
  for (const line of complete.split('\n')) {
    if (!line) {
      continue
    }
    const entry = parseWorktreeRemovalJournalEntry(line, snapshot.journalId)
    if (!entry) {
      continue
    }
    if (entry.op === 'upsert') {
      records.set(entry.record.worktreeId, entry.record)
    } else {
      records.delete(entry.worktreeId)
    }
  }
  return [...records.values()]
}

/** Append only changed records durably; compact into the base snapshot once stale entries accumulate. */
export function appendWorktreeRemovalJournal(
  directory: string,
  current: () => WorktreeRemovalJournalOperation[] | null,
  committed?: () => void,
  compaction?: WorktreeRemovalJournalCompaction
): Promise<void> {
  const snapshotFile = worktreeRemovalRecordsFile(directory)
  return withSidecarSnapshotQueue(snapshotFile, async () => {
    const operations = current()
    if (operations === null || operations.length === 0) {
      return
    }
    const state = await ensureJournalState(directory)
    const payload = encodeWorktreeRemovalJournalOperations(operations, state.journalId)
    const journalFile = worktreeRemovalJournalFile(directory)
    try {
      const handle = await open(journalFile, 'a')
      try {
        await handle.writeFile(payload, 'utf-8')
        await handle.sync()
      } finally {
        await handle.close()
      }
      if (!state.fileExists) {
        await syncDirectory(directory)
        state.fileExists = true
      }
      state.entryCount += operations.length
    } catch (error) {
      // Force re-inspection and torn-tail truncation before any subsequent append.
      journalStates.delete(directory)
      throw error
    }
    committed?.()
    if (compaction && shouldCompactJournal(state.entryCount, compaction.liveCount())) {
      try {
        await writeCompactedSnapshot(directory, compaction.records())
      } catch (error: unknown) {
        console.warn('[worktrees] failed to compact worktree removal journal', error)
      }
    }
  })
}

/** Read current records when the queued write runs so newer state wins; returning null skips a redundant write. */
export function writeWorktreeRemovalRecords(
  directory: string,
  current: () => WorktreeRemovalRecord[] | null,
  committed?: () => void
): Promise<void> {
  const file = worktreeRemovalRecordsFile(directory)
  return withSidecarSnapshotQueue(file, async () => {
    const removals = current()
    if (removals === null) {
      return
    }
    await writeCompactedSnapshot(directory, removals)
    committed?.()
  })
}

/** Drain queued writes and compact any pending journal entries into the base snapshot on orderly close. */
export function closeWorktreeRemovalJournal(
  directory: string,
  records: () => WorktreeRemovalRecord[]
): Promise<void> {
  const file = worktreeRemovalRecordsFile(directory)
  return withSidecarSnapshotQueue(file, async () => {
    const state = journalStates.get(directory)
    journalStates.delete(directory)
    if (state && state.entryCount > 0) {
      try {
        await writeCompactedSnapshot(directory, records())
      } catch (error: unknown) {
        console.warn('[worktrees] failed to compact worktree removal journal on close', error)
      }
    }
  })
}
