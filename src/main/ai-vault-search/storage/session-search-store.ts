import { ensureSessionSearchQuerySchema } from './session-search-query-schema'
import { upgradeSessionSearchTitleIndex } from './session-search-title-index'
import type {
  AntigravityColumnUpdate,
  SessionSearchFileRow,
  SessionSearchFileState,
  SessionSearchRecentRetirementArgs,
  SessionSearchResumableCursor,
  SessionSearchStateCounts
} from './session-search-store-types'
import type SyncDatabase from '../../sqlite/sync-database'
import { SqliteIdleShrinkTimer } from '../../sqlite/row-cache/sqlite-idle-shrink-timer'
import { asRecord } from '../../ai-vault/parsing/session-record-fields'
import { fileVersionStamp, type SessionFileCandidate } from '../../ai-vault/session-scanner-types'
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
import { SessionSearchFileRecords } from './session-search-file-records'
import { seedSessionSearchDeletedRows } from './session-search-index-compaction'

export class SessionSearchStore {
  private readonly db: SyncDatabase
  private readonly writer: SessionSearchIndexWriter
  private readonly idleShrink = new SqliteIdleShrinkTimer()
  private closed = false
  private dbClosed = false
  private retentionCutoffMs: number | null = null
  private readonly orphanCleanup: SessionSearchOrphanCleanup
  private coversTranscriptStmt: ReturnType<SyncDatabase['prepare']> | null = null
  private resumableCursorStmt: ReturnType<SyncDatabase['prepare']> | null = null
  private markFailedFileStmt: ReturnType<SyncDatabase['prepare']> | null = null
  private updateFileStateStmt: ReturnType<SyncDatabase['prepare']> | null = null
  private readonly records: SessionSearchFileRecords

  constructor(
    path: string,
    private readonly onError: (error: unknown) => void = (error) =>
      console.warn(
        '[ai-vault-search] index write failed:',
        error instanceof Error ? error.name : 'IndexError'
      ),
    private readonly onMessagesChanged: (delta: number) => void = () => undefined,
    writerOptions?: {
      trackImport?: boolean
      commitChars?: number
      scheduleDeferredCommit?: (
        candidate: SessionFileCandidate,
        run: () => Promise<boolean>
      ) => void
    }
  ) {
    this.db = openSessionSearchDatabase(path)
    ensureSessionSearchQuerySchema(this.db)
    upgradeSessionSearchTitleIndex(this.db)
    seedSessionSearchDeletedRows(this.db)
    this.orphanCleanup = new SessionSearchOrphanCleanup(
      this.db,
      () => this.closed,
      onMessagesChanged,
      this.onError
    )
    this.records = new SessionSearchFileRecords(this.db)
    this.writer = new SessionSearchIndexWriter(
      this.db,
      writerOptions?.commitChars ?? SESSION_SEARCH_COMMIT_CHARS,
      (sessionRowId) => this.orphanCleanup.request(sessionRowId),
      onMessagesChanged,
      writerOptions?.scheduleDeferredCommit,
      writerOptions?.trackImport
    )
    this.orphanCleanup.request()
    this.scheduleIdleShrink()
  }

  /** Keep reads synchronous: transactions or iterators held across awaits pin the WAL. */
  get connection(): SyncDatabase {
    this.scheduleIdleShrink()
    return this.db
  }

  /** Read-only handle access for status polls and idle shrink without re-arming the shrink timer. */
  get rawConnection(): SyncDatabase {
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
    const stamp = fileVersionStamp(file)
    if (this.closed || typeof stamp !== 'number') {
      return false
    }
    const identity = fileIdentity(file)
    try {
      this.coversTranscriptStmt ??= this.db.prepare(
        // With a known file identity, a missing stored identity must force a rewrite.
        `SELECT 1 FROM files WHERE path = ? AND state = 'current'
           AND mtime_ms = ? AND size_bytes = ? AND byte_offset = size_bytes
           AND (? IS NULL OR (CAST(dev AS REAL) = ? AND CAST(ino AS REAL) = ?))`
      )
      return (
        this.coversTranscriptStmt.get(
          file.path,
          file.mtimeMs,
          stamp,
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
    const stamp = fileVersionStamp(file)
    if (this.closed || typeof stamp !== 'number') {
      return null
    }
    const identity = fileIdentity(file)
    try {
      this.resumableCursorStmt ??= this.db.prepare(
        `SELECT byte_offset AS byteOffset, prefix_hash AS prefixHash FROM files
             WHERE path = ? AND state = 'current' AND prefix_hash IS NOT NULL
             AND byte_offset > 0 AND byte_offset <= ?
             AND (? IS NULL OR (CAST(dev AS REAL) = ? AND CAST(ino AS REAL) = ?))`
      )
      const row = asRecord(
        this.resumableCursorStmt.get(
          file.path,
          stamp,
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
    return this.records.files()
  }

  filesByPaths(paths: readonly string[]): SessionSearchFileRow[] {
    return this.closed ? [] : this.records.filesByPaths(paths)
  }

  filesPaged(signal?: AbortSignal): Promise<SessionSearchFileRow[]> {
    return this.closed ? Promise.resolve([]) : this.records.filesPaged(signal)
  }

  recentRetirementPaths(args: SessionSearchRecentRetirementArgs): Promise<string[]> {
    return this.closed ? Promise.resolve([]) : this.records.recentRetirementPaths(args)
  }

  setFileState(
    path: string,
    state: SessionSearchFileState,
    atMtimeMs?: number,
    failedStamp = atMtimeMs
  ): void {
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
        this.markFailedFileStmt.run(path, atMtimeMs ?? 0, failedStamp ?? null)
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

  stateCounts(cachedMessages?: number): SessionSearchStateCounts {
    return this.records.stateCounts(cachedMessages)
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

  applyAntigravityUpdate(update: AntigravityColumnUpdate): string[] {
    if (this.closed || update.values.length === 0) {
      return []
    }
    const updated = this.records.updateAntigravitySessions(update)
    if (updated.length > 0) {
      this.scheduleIdleShrink()
    }
    return updated
  }

  updateAntigravitySessions(update: AntigravityColumnUpdate): Promise<boolean> {
    if (this.closed) {
      return Promise.resolve(false)
    }
    try {
      this.applyAntigravityUpdate(update)
      return Promise.resolve(true)
    } catch (error) {
      this.onError(error)
      return Promise.resolve(false)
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

  /** Fence writes and background cleanup immediately while an external maintenance step finishes. */
  stopBackgroundWork(): void {
    if (this.closed) {
      return
    }
    this.closed = true
    this.idleShrink.clear()
    this.coversTranscriptStmt =
      this.resumableCursorStmt =
      this.markFailedFileStmt =
      this.updateFileStateStmt =
        null
    this.orphanCleanup.close()
    this.records.close()
    this.writer.close()
  }

  close(): void {
    this.stopBackgroundWork()
    if (!this.dbClosed) {
      this.dbClosed = true
      this.db.close()
    }
  }
}
