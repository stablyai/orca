import { setImmediate as yieldToEventLoop } from 'node:timers/promises'
import type SyncDatabase from '../../sqlite/sync-database'
import type { SessionFileCandidate } from '../../ai-vault/session-scanner-types'
import type {
  TranscriptMessage,
  TranscriptReadOutcome,
  TranscriptSessionIdentity
} from '../../ai-vault/transcripts/session-transcript-consumers'
import { SessionSearchWriteBuffer, SessionSearchStagingBudget } from './session-search-write-buffer'
import { EMPTY_CONTENT_HASH, foldContentHash } from './session-search-content-hash'
import {
  PARTIAL_FILE_CURSOR,
  type SessionSearchFileIdentity,
  type SessionSearchIndexedFile
} from './session-search-file-cursor'
import {
  SessionSearchFileRecords,
  type SessionSearchFileCursor
} from './session-search-file-records'
import {
  commitSessionSearchBatchTransaction,
  DIRECT_SESSION_SEARCH_COMMIT_CHARS,
  runDeferredSessionSearchCommit,
  SESSION_SEARCH_COMMIT_CHARS,
  type SessionSearchBatchState,
  type SessionSearchDeferredCommitScheduler,
  type SessionSearchFileWrite
} from './session-search-deferred-commit'
import { deleteSearchMessages, searchMessageRows } from './session-search-message-rows'
import { recordSessionSearchDeletedRows } from './session-search-index-compaction'

export {
  DIRECT_SESSION_SEARCH_COMMIT_CHARS,
  SESSION_SEARCH_COMMIT_CHARS,
  type SessionSearchFileWrite
}
const INLINE_REMOVE_MESSAGE_LIMIT = 500

export class SessionSearchIndexWriter {
  private readonly records: SessionSearchFileRecords
  private readonly activeWrites = new Map<string, { removed: boolean; readers: number }>()
  private readonly pendingBuffers = new Set<SessionSearchWriteBuffer>()
  private readonly staging: SessionSearchStagingBudget
  private closed = false

  constructor(
    private readonly db: SyncDatabase,
    private readonly commitChars: number = SESSION_SEARCH_COMMIT_CHARS,
    /** Schedule bounded orphan reclamation after commit; synchronous cleanup would enlarge the transaction. */
    private readonly onOrphanedRows: (sessionRowId: number) => void = () => undefined,
    private readonly onMessagesChanged: (delta: number) => void = () => undefined,
    /** Run oversized anonymous spilled commits asynchronously in bounded slices when on the IPC thread. */
    private readonly scheduleDeferredCommit?: SessionSearchDeferredCommitScheduler,
    trackImport?: boolean
  ) {
    this.staging = new SessionSearchStagingBudget(trackImport)
    this.records = new SessionSearchFileRecords(db)
  }

  /** Return null for unknown/replaced files; retain partial files with null byteOffset to force a whole read. */
  indexedFile(path: string, identity: SessionSearchFileIdentity): SessionSearchIndexedFile | null {
    return this.records.indexedFile(path, identity)
  }

  /** Accept append writes only when their starting offset matches this index’s own cursor. */
  beginWrite(
    candidate: SessionFileCandidate,
    mode: 'replace' | 'append',
    previousByteOffset: number,
    identity?: () => TranscriptSessionIdentity | null,
    _indexing?: boolean,
    _signal?: AbortSignal
  ): SessionSearchFileWrite | null {
    if (this.closed) {
      return null
    }
    const cursor = this.records.cursor(candidate.file.path)
    // A legacy writer may have won the race with scanner store selection.
    if (this.scheduleDeferredCommit && this.records.isCjkRepair(cursor)) {
      return null
    }
    if (
      mode === 'append' &&
      (cursor?.byte_offset !== previousByteOffset || previousByteOffset === PARTIAL_FILE_CURSOR)
    ) {
      return null
    }
    // Empty decoded sessions still have resumable cursors; create their session row when content arrives.
    return this.buffered(candidate, cursor, mode === 'append', identity)
  }

  /** Atomically delete source rows and fence active writers; large sessions reclaim messages asynchronously. */
  removeFile(path: string): void {
    const active = this.activeWrites.get(path)
    if (active) {
      active.removed = true
      this.activeWrites.delete(path)
    }
    const cursor = this.records.cursor(path)
    const sessionRowId = cursor?.session_row_id ?? null
    let moreOrphans = false
    this.db.exec('BEGIN IMMEDIATE')
    try {
      let removed = 0
      if (sessionRowId !== null) {
        // Bound inline FTS deletion to 500 rows (<5 ms); larger sessions drain asynchronously.
        removed = deleteSearchMessages(this.db, sessionRowId, INLINE_REMOVE_MESSAGE_LIMIT)
        recordSessionSearchDeletedRows(this.db, removed)
        this.records.deleteSession(sessionRowId)
        moreOrphans = removed === INLINE_REMOVE_MESSAGE_LIMIT
      }
      this.records.deleteFile(path)
      this.db.exec('COMMIT')
      if (removed > 0) {
        this.onMessagesChanged(-removed)
      }
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
    if (moreOrphans && sessionRowId !== null) {
      this.onOrphanedRows(sessionRowId)
    }
  }

  close(): void {
    this.closed = true
    this.records.close()
    for (const buffer of this.pendingBuffers) {
      buffer.release()
    }
    this.pendingBuffers.clear()
    for (const active of this.activeWrites.values()) {
      active.removed = true
    }
    this.activeWrites.clear()
  }

  private buffered(
    candidate: SessionFileCandidate,
    opened: SessionSearchFileCursor | undefined,
    append: boolean,
    identity?: () => TranscriptSessionIdentity | null
  ): SessionSearchFileWrite {
    const db = this.db
    const path = candidate.file.path
    const buffer = new SessionSearchWriteBuffer(this.commitChars, this.staging)
    this.pendingBuffers.add(buffer)
    // Recheck inside each transaction to prevent stale chunks resurrecting deleted or superseded rows.
    let expected = opened
    const openedSession = opened?.session_row_id ?? null
    const repairing = this.records.isCjkRepair(opened)
    let hash =
      append && openedSession !== null
        ? this.records.contentHash(openedSession)
        : EMPTY_CONTENT_HASH
    const lifetime = this.activeWrites.get(path) ?? { removed: false, readers: 0 }
    lifetime.readers++
    this.activeWrites.set(path, lifetime)
    let released = false
    let handedOff = false
    const releaseBuffer = (): void => {
      if (released) {
        return
      }
      released = true
      buffer.release()
      this.pendingBuffers.delete(buffer)
      lifetime.readers--
      if (lifetime.readers === 0 && this.activeWrites.get(path) === lifetime) {
        this.activeWrites.delete(path)
      }
    }
    const discard = (): void => {
      if (!handedOff) {
        releaseBuffer()
      }
    }
    // Replace the session once, hiding old messages through joins; reclaim orphans after commit.
    const batchState: SessionSearchBatchState = {
      session: opened?.session_row_id ?? null,
      replaced: append,
      orphaned: null,
      preservedWorkspace: null
    }
    // Stop buffering after a fence failure rather than opening a doomed transaction per message.
    let fenced = false

    // A missing cursor cannot distinguish a first read from its removed source.
    const current = (): boolean => {
      if (lifetime.removed) {
        return false
      }
      const row = this.records.cursor(path)
      return (
        row?.session_row_id === expected?.session_row_id &&
        row?.byte_offset === expected?.byte_offset
      )
    }

    const write = (
      outcome: TranscriptReadOutcome | null,
      named: TranscriptSessionIdentity | null,
      rows?: Iterable<TranscriptMessage>
    ): boolean => {
      const next = commitSessionSearchBatchTransaction({
        staging: this.staging,
        db,
        records: this.records,
        candidate,
        append,
        opened,
        state: batchState,
        hash,
        outcome,
        named,
        rows: rows ?? buffer.rows(),
        isCurrent: current,
        onFenced: () => {
          fenced = true
        },
        onMessagesChanged: this.onMessagesChanged,
        onOrphanedRows: this.onOrphanedRows,
        dropSession: (rowId) => this.dropSession(rowId)
      })
      if (!next) {
        return false
      }
      expected = next
      if (!rows) {
        buffer.clear(next.session_row_id !== null)
      }
      return true
    }

    let yieldNeeded = false
    const stage = (rows: Iterable<TranscriptMessage>): void => {
      if (released || fenced || this.closed) {
        discard()
        return
      }
      for (const row of rows) {
        buffer.add(row)
        if (!buffer.ready) {
          continue
        }
        const named = repairing ? null : (identity?.() ?? null)
        if (!named && buffer.spillReady) {
          buffer.spill()
          yieldNeeded = true
        } else if (named) {
          if (!write(null, named)) {
            fenced = true
            discard()
            return
          }
          yieldNeeded = true
        }
      }
    }
    return {
      cancelled: () => fenced || lifetime.removed || this.closed,
      drain: () => {
        if (!yieldNeeded) {
          return Promise.resolve()
        }
        yieldNeeded = false
        return yieldToEventLoop()
      },
      add: (message) => {
        hash = foldContentHash(hash, [message])
        stage(searchMessageRows([message]))
      },
      addPrepared: (rows, preparedHash) => {
        hash = preparedHash
        stage(rows)
      },
      commit: (outcome) => {
        const interrupted = repairing && (outcome.incomplete || outcome.cancelled)
        if (released || fenced || this.closed || interrupted) {
          discard()
          return false
        }
        const decoded = outcome.session
        const unindexedPrefix = append && opened?.session_row_id === null && decoded !== null
        if (
          this.scheduleDeferredCommit &&
          decoded &&
          !unindexedPrefix &&
          (buffer.hasSpilled || buffer.totalCharacters > this.commitChars)
        ) {
          handedOff = true
          this.scheduleDeferredCommit(candidate, () =>
            runDeferredSessionSearchCommit({
              buffer,
              commitChars: this.commitChars,
              outcome,
              isAborted: () => this.closed || fenced || lifetime.removed,
              writeSlice: write,
              release: releaseBuffer
            })
          )
          return true
        }
        try {
          return write(outcome, null)
        } finally {
          discard()
        }
      },
      discard
    }
  }

  private dropSession(sessionRowId: number | null): number {
    if (sessionRowId === null) {
      return 0
    }
    const removed = deleteSearchMessages(this.db, sessionRowId)
    recordSessionSearchDeletedRows(this.db, removed)
    this.records.deleteSession(sessionRowId)
    return removed
  }
}
