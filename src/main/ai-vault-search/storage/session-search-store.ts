import { ensureSessionSearchQuerySchema } from './session-search-query-schema'
import type {
  SessionSearchFileRow,
  SessionSearchFileState,
  SessionSearchResumableCursor,
  SessionSearchStateCounts
} from './session-search-store-types'
import type SyncDatabase from '../../sqlite/sync-database'
import { SqliteIdleShrinkTimer } from '../../sqlite/row-cache/sqlite-idle-shrink-timer'
import { asRecord } from '../../ai-vault/parsing/session-record-fields'
import type { SessionFileCandidate } from '../../ai-vault/session-scanner-types'
import type { TranscriptSessionIdentity } from '../../ai-vault/transcripts/session-transcript-consumers'
import {
  fileIdentity,
  type SessionSearchFileIdentity,
  type SessionSearchIndexedFile
} from './session-search-file-cursor'
import {
  SESSION_SEARCH_COMMIT_CHARS,
  SessionSearchIndexWriter,
  type SessionSearchFileWrite
} from './session-search-index-writer'
import {
  deleteExpiredSearchFiles,
  SessionSearchOrphanCleanup
} from './session-search-retention-delete'
import { openSessionSearchDatabase } from './session-search-schema'
import { seedSessionSearchDeletedRows } from './session-search-index-compaction'
import { isSessionSearchJumpAgent } from '../../../shared/ai-vault/search/ai-vault-search-jump'

export class SessionSearchStore {
  private readonly db: SyncDatabase
  private readonly writer: SessionSearchIndexWriter
  private readonly idleShrink = new SqliteIdleShrinkTimer()
  private closed = false
  private retentionCutoffMs: number | null = null
  private readonly orphanCleanup: SessionSearchOrphanCleanup
  private coversTranscriptStmt: ReturnType<SyncDatabase['prepare']> | null = null
  private resumableCursorStmt: ReturnType<SyncDatabase['prepare']> | null = null
  private markFailedFileStmt: ReturnType<SyncDatabase['prepare']> | null = null
  private updateFileStateStmt: ReturnType<SyncDatabase['prepare']> | null = null

  constructor(
    path: string,
    private readonly onError: (error: unknown) => void = (error) =>
      console.warn(
        '[ai-vault-search] index write failed:',
        error instanceof Error ? error.name : 'IndexError'
      ),
    private readonly onMessagesChanged: (delta: number) => void = () => undefined
  ) {
    this.db = openSessionSearchDatabase(path)
    ensureSessionSearchQuerySchema(this.db)
    seedSessionSearchDeletedRows(this.db)
    this.orphanCleanup = new SessionSearchOrphanCleanup(
      this.db,
      () => this.closed,
      onMessagesChanged,
      this.onError
    )
    this.writer = new SessionSearchIndexWriter(
      this.db,
      SESSION_SEARCH_COMMIT_CHARS,
      (sessionRowId) => this.orphanCleanup.request(sessionRowId),
      onMessagesChanged
    )
    this.orphanCleanup.request()
    this.scheduleIdleShrink()
  }

  /** Keep reads synchronous: transactions or iterators held across awaits pin the WAL. */
  get connection(): SyncDatabase {
    this.scheduleIdleShrink()
    return this.db
  }

  private scheduleIdleShrink(): void {
    if (!this.closed) {
      this.idleShrink.schedule(() => (this.closed ? null : this.db))
    }
  }

  setRetentionCutoffMs(cutoffMs: number | null): void {
    this.retentionCutoffMs = cutoffMs
  }

  get retentionCutoff(): number | null {
    return this.retentionCutoffMs
  }

  indexedFile(path: string, identity: SessionSearchFileIdentity): SessionSearchIndexedFile | null {
    try {
      return this.writer.indexedFile(path, identity)
    } catch (error) {
      this.onError(error)
      return null
    }
  }

  /** A cold list read must not rewrite a complete, unchanged search entry. */
  coversTranscript(candidate: SessionFileCandidate): boolean {
    const file = candidate.file
    if (this.closed || typeof file.sizeBytes !== 'number') {
      return false
    }
    const identity = fileIdentity(file)
    try {
      this.coversTranscriptStmt ??= this.db.prepare(
        // With a known file identity, a missing stored identity must force a rewrite.
        `SELECT 1 FROM files WHERE path = ? AND state = 'current'
           AND mtime_ms = ? AND size_bytes = ? AND byte_offset = size_bytes
           AND (?=0 OR anchor_stamp<>0 OR session_row_id IS NULL)
           AND (? IS NULL OR (CAST(dev AS REAL) = ? AND CAST(ino AS REAL) = ?))`
      )
      return (
        this.coversTranscriptStmt.get(
          file.path,
          file.mtimeMs,
          file.sizeBytes,
          Number(isSessionSearchJumpAgent(candidate.agent)),
          identity?.dev ?? null,
          identity?.dev ?? null,
          identity?.ino ?? null
        ) !== undefined
      )
    } catch (error) {
      this.onError(error)
      return false
    }
  }

  /** A current cursor within the file and the hash a replacement read must reproduce to append there; at EOF an unchanged reread appends nothing. */
  resumableCursor(candidate: SessionFileCandidate): SessionSearchResumableCursor | null {
    const file = candidate.file
    if (this.closed || typeof file.sizeBytes !== 'number') {
      return null
    }
    const identity = fileIdentity(file)
    try {
      this.resumableCursorStmt ??= this.db.prepare(
        `SELECT byte_offset AS byteOffset, prefix_hash AS prefixHash FROM files
             WHERE path = ? AND state = 'current' AND prefix_hash IS NOT NULL
             AND byte_offset > 0 AND byte_offset <= ? AND (?=0 OR anchor_stamp<>0 OR session_row_id IS NULL)
             AND (? IS NULL OR (CAST(dev AS REAL) = ? AND CAST(ino AS REAL) = ?))`
      )
      const row = asRecord(
        this.resumableCursorStmt.get(
          file.path,
          file.sizeBytes,
          Number(isSessionSearchJumpAgent(candidate.agent)),
          identity?.dev ?? null,
          identity?.dev ?? null,
          identity?.ino ?? null
        )
      )
      return typeof row?.byteOffset === 'number' && typeof row.prefixHash === 'string'
        ? { byteOffset: row.byteOffset, prefixHash: row.prefixHash }
        : null
    } catch (error) {
      this.onError(error)
      return null
    }
  }

  beginWrite(
    candidate: SessionFileCandidate,
    mode: 'replace' | 'append',
    previousByteOffset: number,
    identity?: () => TranscriptSessionIdentity | null,
    _indexing?: boolean,
    _signal?: AbortSignal
  ): SessionSearchFileWrite | null {
    if (
      this.closed ||
      (this.retentionCutoffMs !== null && candidate.file.mtimeMs < this.retentionCutoffMs)
    ) {
      return null
    }
    try {
      return this.writer.beginWrite(candidate, mode, previousByteOffset, identity)
    } catch (error) {
      this.reportWriteFailure(error)
      return null
    }
  }

  /** Mark current after commit; a crash in between causes a harmless reread. */
  writeCommitted(candidate: SessionFileCandidate): void {
    this.setFileState(candidate.file.path, 'current')
    this.scheduleIdleShrink()
  }

  reportWriteFailure(error: unknown): void {
    this.onError(error)
  }

  files(): SessionSearchFileRow[] {
    return (
      this.db
        .prepare(
          // Numeric stat IDs may exceed SQLite's safe INTEGER-to-number read range.
          `SELECT path, CAST(dev AS REAL) AS dev, CAST(ino AS REAL) AS ino,
                  mtime_ms AS mtimeMs, size_bytes AS sizeBytes,
                  state, fail_count AS failCount, failed_mtime_ms AS failedMtimeMs
           FROM files`
        )
        .all() as (Omit<SessionSearchFileRow, 'identity'> & {
        dev: number | null
        ino: number | null
      })[]
    ).map((row) => ({
      path: row.path,
      identity:
        typeof row.dev === 'number' && typeof row.ino === 'number'
          ? { dev: row.dev, ino: row.ino }
          : null,
      mtimeMs: row.mtimeMs,
      sizeBytes: row.sizeBytes,
      state: row.state,
      failCount: row.failCount,
      failedMtimeMs: row.failedMtimeMs
    }))
  }

  setFileState(path: string, state: SessionSearchFileState, atMtimeMs?: number): void {
    try {
      if (state === 'failed') {
        // Persist initial failures too, or unreadable new files retry forever.
        this.markFailedFileStmt ??= this.db.prepare(
          `INSERT INTO files(path, byte_offset, mtime_ms, state, fail_count, failed_mtime_ms)
             VALUES (?, 0, ?, 'failed', 1, ?)
             ON CONFLICT(path) DO UPDATE SET
               state = 'failed',
               fail_count = files.fail_count + 1,
               failed_mtime_ms = excluded.failed_mtime_ms`
        )
        this.markFailedFileStmt.run(path, atMtimeMs ?? 0, atMtimeMs ?? null)
        return
      }
      this.updateFileStateStmt ??= this.db.prepare(
        'UPDATE files SET state = ?, fail_count = 0, failed_mtime_ms = NULL WHERE path = ?'
      )
      this.updateFileStateStmt.run(state, path)
    } catch (error) {
      this.onError(error)
    }
  }

  stateCounts(): SessionSearchStateCounts {
    const rows = this.db.prepare('SELECT state, count(*) AS n FROM files GROUP BY state').all() as {
      state: SessionSearchFileState
      n: number
    }[]
    const counts: SessionSearchStateCounts = {
      current: 0,
      due: 0,
      failed: 0,
      sessionsByAgent: this.sessionsByAgent(),
      messages: 0
    }
    for (const row of rows) {
      counts[row.state] = Number(row.n)
    }
    counts.messages = Number(
      asRecord(this.db.prepare('SELECT count(*) AS n FROM messages').get())?.n ?? 0
    )
    return counts
  }

  // Count indexed sessions without scanning their messages on every status poll.
  private sessionsByAgent(): Record<string, number> {
    const rows = this.db.prepare('SELECT agent, count(*) AS n FROM sessions GROUP BY agent').all()
    const counts: Record<string, number> = {}
    for (const row of rows) {
      const agent = asRecord(row)?.agent
      const total = asRecord(row)?.n
      if (typeof agent === 'string' && typeof total === 'number') {
        counts[agent] = total
      }
    }
    return counts
  }

  /** Only proven deletion permits removal; unreadable sources retain their indexed rows. */
  removeFile(path: string): void {
    try {
      this.writer.removeFile(path)
      this.orphanCleanup.checkCompaction()
      this.scheduleIdleShrink()
    } catch (error) {
      this.onError(error)
    }
  }

  async purgeOlderThan(cutoffMs: number | null, signal?: AbortSignal): Promise<void> {
    try {
      await deleteExpiredSearchFiles(
        this.db,
        cutoffMs,
        () => this.closed || signal?.aborted === true,
        undefined,
        this.onMessagesChanged,
        false
      )
      this.orphanCleanup.request()
      this.scheduleIdleShrink()
    } catch (error) {
      if (!this.closed) {
        this.onError(error)
      }
    }
  }

  close(): void {
    // Repeated close calls throw ERR_INVALID_STATE in node:sqlite.
    if (this.closed) {
      return
    }
    this.closed = true
    this.idleShrink.clear()
    this.coversTranscriptStmt = null
    this.resumableCursorStmt = null
    this.markFailedFileStmt = null
    this.updateFileStateStmt = null
    this.orphanCleanup.close()
    this.writer.close()
    this.db.close()
  }
}
