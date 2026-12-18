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
import { PARTIAL_FILE_CURSOR } from './session-search-file-cursor'
import type {
  SessionSearchFileCursor,
  SessionSearchFileRecords
} from './session-search-file-records'
import { insertSearchMessage } from './session-search-message-rows'
import type { SessionSearchWriteBuffer } from './session-search-write-buffer'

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
  retainPrefix?: boolean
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
      // Even an append needs a new owner so older Kimi writers see that the manifest cursor changed.
      if (state.retainPrefix) {
        db.prepare('UPDATE messages SET session_row_id = ? WHERE session_row_id = ?').run(
          state.session,
          previous
        )
      } else {
        state.orphaned = previous
      }
      records.deleteSession(previous)
    }
    state.replaced = true
  }
  let inserted = 0
  for (const row of args.rows) {
    insertSearchMessage(db, state.session, row)
    inserted++
  }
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

export function commitSessionSearchBatchTransaction(args: {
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
      args.db.exec('BEGIN IMMEDIATE')
      try {
        if (!args.isCurrent()) {
          args.onFenced()
          args.db.exec('ROLLBACK')
          return null
        }
        const unindexedPrefix =
          args.append && args.opened?.session_row_id === null && decoded !== null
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
        args.onMessagesChanged(delta)
      } catch (error) {
        args.db.exec('ROLLBACK')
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
  priorKimi?: {
    db: SyncDatabase
    opened: SessionSearchFileCursor
    state: SessionSearchBatchState
  }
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
      if (args.priorKimi) {
        const { db, opened, state } = args.priorKimi
        if (
          !state.replaced &&
          opened.session_row_id !== null &&
          opened.byte_offset !== PARTIAL_FILE_CURSOR
        ) {
          state.retainPrefix = await args.buffer.skipIndexedPrefix(
            db,
            opened.session_row_id,
            args.isAborted
          )
          if (args.isAborted()) {
            return false
          }
        }
      }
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
