import { setImmediate as yieldToEventLoop } from 'node:timers/promises'
import type { SessionFileCandidate } from '../../ai-vault/session-scanner-types'
import type {
  TranscriptMessage,
  TranscriptReadOutcome,
  TranscriptSessionIdentity
} from '../../ai-vault/transcripts/session-transcript-consumers'
import type SyncDatabase from '../../sqlite/sync-database'
import { traceSessionSearch } from '../session-search-trace'
import type { SessionContentHash } from './session-search-content-hash'
import { PARTIAL_FILE_CURSOR, type SessionSearchFileCursor } from './session-search-file-cursor'
import type { SessionSearchFileRecords } from './session-search-file-records'
import { insertSearchMessages } from './session-search-message-rows'
import type {
  SessionSearchWriteBuffer,
  SessionSearchStagingBudget
} from './session-search-write-buffer'

/** Chunk named reads at this decoded-text threshold; anonymous reads spill before atomic publication. */
export const SESSION_SEARCH_COMMIT_CHARS = 32 * 1024 * 1024
/** Bound each synchronous FTS transaction on the scanner IPC thread well below the 2s cancel timeout. */
export const DIRECT_SESSION_SEARCH_COMMIT_CHARS = 256 * 1024

export type SessionSearchFileWrite = {
  /** Commit named chunks at the ceiling; spill anonymous reads privately until atomic publication. */
  add(message: TranscriptMessage): void
  failed?(): boolean
  cancelled?(): boolean
  drain?(): Promise<void>
  addPrepared?(rows: Iterable<TranscriptMessage>, hash: SessionContentHash): void
  /** Atomically publish final rows, metadata, and cursor; return false if the source changed meanwhile. */
  commit(outcome: TranscriptReadOutcome): boolean
  /** Ends an incomplete or failed read without publishing its buffered rows. */
  discard(): void
}

export type SessionSearchDeferredCommitScheduler = (
  candidate: SessionFileCandidate,
  run: () => Promise<boolean>
) => void

export type SessionSearchBatchState = {
  session: number | null
  replaced: boolean
  orphaned: number | null
  preservedWorkspace: { sessionId: string; cwd: string | null } | null
}

/** Execute the body of a single write transaction for either inline or deferred sliced commits. */
export function applySessionSearchBatchRows(args: {
  db: SyncDatabase
  records: SessionSearchFileRecords
  candidate: SessionFileCandidate
  state: SessionSearchBatchState
  hash: SessionContentHash
  outcome: TranscriptReadOutcome | null
  named: TranscriptSessionIdentity | null
  rows: Iterable<TranscriptMessage>
  unindexedPrefix: boolean
  dropSession: (sessionRowId: number | null) => number
}): number {
  const { db, records, candidate, state, hash, outcome, named, unindexedPrefix } = args
  const decoded = outcome?.session ?? null
  if (outcome && (!decoded || unindexedPrefix)) {
    const removed = args.dropSession(state.session)
    state.session = null
    if (unindexedPrefix) {
      records.upsertFile(candidate, PARTIAL_FILE_CURSOR, null)
    } else {
      records.upsertFile(candidate, outcome.byteOffset, null, outcome.prefixHash)
    }
    return -removed
  }
  const captureWorkspace = (rowId: number | null): void => {
    if (candidate.agent === 'antigravity' && rowId !== null && !state.preservedWorkspace?.cwd) {
      state.preservedWorkspace = records.sessionWorkspace(rowId)
    }
  }
  const preserveCwd = <T extends { sessionId: string; cwd: string | null }>(target: T): T =>
    candidate.agent === 'antigravity' &&
    !target.cwd &&
    state.preservedWorkspace?.cwd &&
    state.preservedWorkspace.sessionId === target.sessionId
      ? { ...target, cwd: state.preservedWorkspace.cwd }
      : target
  if (state.replaced) {
    if ((decoded && !decoded.cwd) || (named && !named.cwd)) {
      captureWorkspace(state.session)
    }
    state.session ??= records.createSessionRow(candidate)
  } else {
    const previous = state.session
    captureWorkspace(previous)
    state.session = records.createSessionRow(candidate)
    if (previous !== null) {
      records.deleteSession(previous)
      state.orphaned = previous
    }
    state.replaced = true
  }
  const inserted = insertSearchMessages(db, state.session, args.rows)
  if (decoded) {
    records.updateSession(preserveCwd(decoded), state.session, hash)
  } else if (named) {
    records.updateProvisionalSession(state.session, preserveCwd(named), candidate)
  }
  records.upsertFile(
    candidate,
    outcome ? outcome.byteOffset : PARTIAL_FILE_CURSOR,
    state.session,
    outcome?.prefixHash
  )
  return inserted
}

// Below nine blocks the refresh has nothing to correct yet, so it stays due instead of being spent.
function hasNineFtsBlocks(db: SyncDatabase): boolean {
  try {
    return db.prepare('SELECT 1 FROM messages_fts_data LIMIT 1 OFFSET 8').get() !== undefined
  } catch {
    return false
  }
}

// FTS5 can keep scanning every block on segment deletion if SQLite first saw fewer than nine.
// ANALYZE can read the whole table, so this one-off check skips tables past 2,048 blocks (8 MiB).
function hasStaleFtsEstimate(db: SyncDatabase): boolean {
  const stale = db.prepare(`
    SELECT 1 FROM sqlite_stat1
    WHERE tbl = 'messages_fts_data' AND idx IS NULL AND CAST(stat AS INTEGER) < 9
      AND EXISTS (SELECT 1 FROM messages_fts_data LIMIT 1 OFFSET 8)
      AND NOT EXISTS (SELECT 1 FROM messages_fts_data LIMIT 1 OFFSET 2048)
  `)
  try {
    return stale.get() !== undefined
  } finally {
    stale.close?.()
  }
}

// Keep the write lock across optional maintenance, even if the statistics are unavailable.
function refreshSmallFtsEstimate(db: SyncDatabase): boolean {
  try {
    if (!hasStaleFtsEstimate(db)) {
      return false
    }
    db.exec('SAVEPOINT refresh_fts')
  } catch {
    return false
  }
  try {
    db.exec('ANALYZE messages_fts_data')
  } catch {
    if (db.isTransaction) {
      db.exec('ROLLBACK TO refresh_fts; RELEASE refresh_fts')
    }
    return false
  }
  db.exec('RELEASE refresh_fts')
  return true
}

export function commitSessionSearchBatchTransaction(args: {
  staging: SessionSearchStagingBudget
  db: SyncDatabase
  records: SessionSearchFileRecords
  candidate: SessionFileCandidate
  append: boolean
  opened: SessionSearchFileCursor | undefined
  state: SessionSearchBatchState
  hash: SessionContentHash
  outcome: TranscriptReadOutcome | null
  named: TranscriptSessionIdentity | null
  rows: Iterable<TranscriptMessage>
  isCurrent: () => boolean
  onFenced: () => void
  onMessagesChanged: (delta: number) => void
  onOrphanedRows: (sessionRowId: number) => void
  dropSession: (sessionRowId: number | null) => number
}): SessionSearchFileCursor | null {
  return traceSessionSearch(
    args.append ? 'commit' : 'replace',
    () => {
      const decoded = args.outcome?.session ?? null
      const unindexedPrefix =
        args.append && args.opened?.session_row_id === null && decoded !== null
      const analyze =
        args.staging.analysisDue &&
        !unindexedPrefix &&
        (decoded !== null || args.named !== null) &&
        hasNineFtsBlocks(args.db)
      let refreshed = false
      args.db.exec('BEGIN IMMEDIATE')
      try {
        let current = args.isCurrent()
        if (current && analyze && args.db.isTransaction) {
          try {
            refreshed = refreshSmallFtsEstimate(args.db)
          } catch {
            // Roll back if savepoint cleanup left the transaction in an uncertain state.
            if (args.db.isTransaction) {
              args.db.exec('ROLLBACK')
            }
          }
          // SQLite may abort the entire transaction on an I/O error.
          if (!args.db.isTransaction) {
            args.db.exec('BEGIN IMMEDIATE')
            current = args.isCurrent()
          }
        }
        if (!current) {
          args.onFenced()
          args.db.exec('ROLLBACK')
          return null
        }
        const delta = applySessionSearchBatchRows({
          db: args.db,
          records: args.records,
          candidate: args.candidate,
          state: args.state,
          hash: args.hash,
          outcome: args.outcome,
          named: args.named,
          rows: args.rows,
          unindexedPrefix,
          dropSession: args.dropSession
        })
        args.db.exec('COMMIT')
        if (analyze) {
          // Once a write succeeds, avoid retrying failed maintenance on every remaining file.
          args.staging.finishAnalysis(refreshed)
        }
        args.onMessagesChanged(delta)
      } catch (error) {
        if (args.db.isTransaction !== false) {
          args.db.exec('ROLLBACK')
        }
        throw error
      }
      if (args.state.orphaned !== null) {
        const retired = args.state.orphaned
        args.state.orphaned = null
        args.onOrphanedRows(retired)
      }
      return {
        session_row_id: args.state.session,
        byte_offset: args.outcome ? args.outcome.byteOffset : PARTIAL_FILE_CURSOR
      }
    },
    { append: args.append ? 1 : 0, replace: args.append ? 0 : 1, rescueRejections: 0 }
  )
}

export function runDeferredSessionSearchCommit(args: {
  buffer: SessionSearchWriteBuffer
  commitChars: number
  outcome: TranscriptReadOutcome
  isAborted: () => boolean
  writeSlice: (
    outcome: TranscriptReadOutcome | null,
    provisional: TranscriptSessionIdentity | null,
    rows: readonly TranscriptMessage[]
  ) => boolean
  release: () => void
}): Promise<boolean> {
  const decoded = args.outcome.session!
  const provisional: TranscriptSessionIdentity = {
    sessionId: decoded.sessionId,
    title: decoded.title,
    cwd: decoded.cwd,
    createdAt: decoded.createdAt,
    updatedAt: decoded.updatedAt
  }
  return (async () => {
    try {
      while (!args.buffer.isEmpty) {
        if (args.isAborted()) {
          return false
        }
        const slice = args.buffer.takeChunk(args.commitChars)
        const final = args.buffer.isEmpty
        if (!args.writeSlice(final ? args.outcome : null, final ? null : provisional, slice)) {
          return false
        }
        if (!final) {
          await yieldToEventLoop()
        }
      }
      return true
    } finally {
      args.release()
    }
  })()
}
