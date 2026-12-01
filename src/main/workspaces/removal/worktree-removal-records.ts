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
  countCompleteJournalLines,
  encodeWorktreeRemovalJournalOperations,
  isRecordValue,
  parseJournalId,
  parseWorktreeRemovalRecord,
  replayWorktreeRemovalJournalBytes,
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
  /** Reject new admissions before appending when compaction debt cannot be cleared. */
  requireHealthy?: boolean
}

type JournalState = {
  journalId: string
  entryCount: number
  fileExists: boolean
  compactionFailed: boolean
  nextCompactEntryCount: number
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

function shouldCompactJournal(entryCount: number, liveRecordCount: number): boolean {
  return entryCount >= WORKTREE_REMOVAL_JOURNAL_COMPACT_MIN_ENTRIES && entryCount >= liveRecordCount
}

async function truncateJournalFile(journalFile: string, size: number): Promise<void> {
  const handle = await open(journalFile, 'r+')
  try {
    await handle.truncate(size)
    await handle.sync()
  } finally {
    await handle.close().catch(() => {})
  }
}

async function writeCompactedSnapshot(
  directory: string,
  removals: WorktreeRemovalRecord[]
): Promise<JournalState> {
  const nextJournalId = randomUUID()
  await writeSidecarSnapshot(worktreeRemovalRecordsFile(directory), {
    version: WORKTREE_REMOVAL_RECORDS_VERSION,
    journalId: nextJournalId,
    removals
  } satisfies PersistedWorktreeRemovalRecords)
  // Snapshot publication already advanced the on-disk generation; update cache before retiring the old journal.
  const state: JournalState = {
    journalId: nextJournalId,
    entryCount: 0,
    fileExists: true,
    compactionFailed: false,
    nextCompactEntryCount: WORKTREE_REMOVAL_JOURNAL_COMPACT_MIN_ENTRIES
  }
  journalStates.set(directory, state)
  const journalFile = worktreeRemovalJournalFile(directory)
  try {
    await rm(journalFile, { force: true })
    await syncDirectory(directory)
    state.fileExists = false
  } catch (rmError: unknown) {
    try {
      await truncateJournalFile(journalFile, 0)
    } catch {
      state.compactionFailed = true
      state.nextCompactEntryCount = Math.max(
        WORKTREE_REMOVAL_JOURNAL_COMPACT_MIN_ENTRIES,
        removals.length
      )
      console.warn('[worktrees] failed to retire compacted worktree removal journal', rmError)
    }
  }
  return state
}

async function ensureJournalState(directory: string): Promise<JournalState> {
  const existing = journalStates.get(directory)
  if (existing) {
    return existing
  }
  const snapshot = await readSnapshotState(directory)
  // Always establish a snapshot generation before accepting incremental writes so older builds invalidate stale journals.
  if (snapshot.journalId === undefined) {
    return writeCompactedSnapshot(directory, snapshot.removals)
  }
  const journalFile = worktreeRemovalJournalFile(directory)
  const bytes = await readJournalBytes(directory)
  let entryCount = 0
  let fileExists = false
  if (bytes !== null) {
    fileExists = true
    let completeSize = bytes.length
    if (completeSize > 0 && bytes[completeSize - 1] !== 0x0a) {
      completeSize = bytes.lastIndexOf(0x0a) + 1
      await truncateJournalFile(journalFile, completeSize)
    }
    entryCount = countCompleteJournalLines(bytes, completeSize)
  }
  const state: JournalState = {
    journalId: snapshot.journalId,
    entryCount,
    fileExists,
    compactionFailed: false,
    nextCompactEntryCount: WORKTREE_REMOVAL_JOURNAL_COMPACT_MIN_ENTRIES
  }
  journalStates.set(directory, state)
  return state
}

export async function readWorktreeRemovalRecords(
  directory: string
): Promise<WorktreeRemovalRecord[]> {
  const snapshot = await readSnapshotState(directory)
  const records = new Map<string, WorktreeRemovalRecord>()
  for (const record of snapshot.removals) {
    records.set(record.worktreeId, record)
  }
  if (snapshot.journalId === undefined) {
    return [...records.values()]
  }
  let bytes: Buffer | null
  try {
    bytes = await readJournalBytes(directory)
  } catch {
    // An unreadable journal may hold a failure checkpoint; never auto-resume pending snapshot records.
    return [...records.values()].filter((record) => record.failure !== undefined)
  }
  if (bytes === null || bytes.length === 0) {
    return [...records.values()]
  }
  return replayWorktreeRemovalJournalBytes(records, bytes, snapshot.journalId)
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
    let state = await ensureJournalState(directory)
    if (
      compaction?.requireHealthy &&
      (state.compactionFailed || shouldCompactJournal(state.entryCount, compaction.liveCount()))
    ) {
      state = await writeCompactedSnapshot(directory, compaction.records())
      if (state.compactionFailed) {
        throw new Error('Could not retire compacted worktree removal journal.')
      }
    }
    const payload = encodeWorktreeRemovalJournalOperations(operations, state.journalId)
    const journalFile = worktreeRemovalJournalFile(directory)
    try {
      const handle = await open(journalFile, 'a')
      let previousSize = 0
      let startedWrite = false
      try {
        previousSize = (await handle.stat()).size
        startedWrite = true
        await handle.writeFile(payload, 'utf-8')
        await handle.sync()
      } catch (error) {
        if (startedWrite) {
          await handle.truncate(previousSize).catch(() => {})
          await handle.sync().catch(() => {})
        }
        throw error
      } finally {
        await handle.close().catch((closeError: unknown) => {
          console.warn('[worktrees] failed to close worktree removal journal handle', closeError)
        })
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
    if (compaction) {
      const liveCount = compaction.liveCount()
      if (
        state.entryCount >= state.nextCompactEntryCount &&
        shouldCompactJournal(state.entryCount, liveCount)
      ) {
        try {
          await writeCompactedSnapshot(directory, compaction.records())
        } catch (error: unknown) {
          state.compactionFailed = true
          state.nextCompactEntryCount =
            state.entryCount + Math.max(WORKTREE_REMOVAL_JOURNAL_COMPACT_MIN_ENTRIES, liveCount)
          console.warn('[worktrees] failed to compact worktree removal journal', error)
        }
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
  records: () => WorktreeRemovalRecord[],
  hasPendingChanges = false
): Promise<void> {
  const file = worktreeRemovalRecordsFile(directory)
  return withSidecarSnapshotQueue(file, async () => {
    const state = journalStates.get(directory)
    journalStates.delete(directory)
    const hasUncompactedJournal =
      hasPendingChanges ||
      (state !== undefined
        ? state.entryCount > 0 || state.fileExists
        : (await readJournalBytes(directory).catch(() => null)) !== null)
    if (hasUncompactedJournal) {
      try {
        await writeCompactedSnapshot(directory, records())
      } catch (error: unknown) {
        console.warn('[worktrees] failed to compact worktree removal journal on close', error)
      }
      journalStates.delete(directory)
    }
  })
}
