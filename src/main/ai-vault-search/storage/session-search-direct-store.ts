import { setImmediate as yieldToEventLoop } from 'node:timers/promises'
import { createAiVaultScanCancelledError } from '../../ai-vault/scan-lifecycle/ai-vault-scan-cancellation'
import type { SessionCommittedStat } from '../../ai-vault/discovery/session-discovery-stat-cache'
import type { SessionFileCandidate } from '../../ai-vault/session-scanner-types'
import type { TranscriptSessionIdentity } from '../../ai-vault/transcripts/session-transcript-consumers'
import type SyncDatabase from '../../sqlite/sync-database'
import { failedReadStamp, type SessionSearchFileIdentity } from './session-search-file-cursor'
import { readIndexGeneration } from './session-search-index-generation'
import {
  DIRECT_SESSION_SEARCH_COMMIT_CHARS,
  type SessionSearchFileWrite
} from './session-search-index-writer'
import { isBunAotExecutable } from '#shared/runtime/bun-compiled-executable'
import { SessionSearchStore } from './session-search-store'
import type {
  AntigravityColumnUpdate,
  SessionSearchFileRow,
  SessionSearchFileState,
  SessionSearchIndexStore,
  SessionSearchRecentRetirementArgs,
  SessionSearchResumableCursor,
  SessionSearchStateCounts
} from './session-search-store-types'
import { SessionSearchToolPurge } from './session-search-tool-purge'

const EMPTY_COUNTS: SessionSearchStateCounts = {
  current: 0,
  due: 0,
  failed: 0,
  messages: 0,
  sessionsByAgent: {}
}

/**
 * In-process writer store for the dedicated scanner child process: avoids spawning a second V8
 * isolate, structured-cloning transcript batches, and pinning a duplicate files Map in RAM.
 */
export class SessionSearchDirectStore implements SessionSearchIndexStore {
  private store: SessionSearchStore | null = null
  private toolPurge: SessionSearchToolPurge | null = null
  private toolPurgeRun: Promise<void> | null = null
  private deferredCommits = Promise.resolve()
  private readonly deferredCommitCounts = new Map<string, number>()
  private committedStatStmt: ReturnType<SyncDatabase['prepare']> | null = null
  private dataVersion: unknown = undefined
  private cachedMessages: number | undefined = undefined
  private lastGeneration = 0
  private cutoff: number | null = null
  private closed = false
  private retirement = Promise.resolve()

  constructor(
    private readonly path: string,
    private readonly onError: (error: unknown) => void,
    private readonly onInvalidated: () => void = () => undefined
  ) {}

  get acceptingReads(): boolean {
    return !this.closed && this.store !== null
  }

  get retentionCutoff(): number | null {
    return this.cutoff
  }

  get generation(): number {
    if (!this.store || this.closed) {
      return this.lastGeneration
    }
    try {
      this.lastGeneration = readIndexGeneration(this.store.rawConnection)
    } catch (error) {
      this.onError(error)
    }
    return this.lastGeneration
  }

  setRetentionCutoffMs(cutoff: number | null): void {
    this.cutoff = cutoff
    this.store?.setRetentionCutoffMs(cutoff)
  }

  async prepare(): Promise<void> {
    if (this.closed) {
      throw createAiVaultScanCancelledError()
    }
    const onMessagesChanged = (delta: number): void => {
      if (this.cachedMessages !== undefined) {
        this.cachedMessages = Math.max(0, this.cachedMessages + delta)
      }
    }
    if (!this.store) {
      const store = new SessionSearchStore(this.path, this.onError, onMessagesChanged, {
        trackImport: !('bun' in process.versions) || isBunAotExecutable(),
        commitChars: DIRECT_SESSION_SEARCH_COMMIT_CHARS,
        scheduleDeferredCommit: (candidate, run) => this.enqueueDeferredCommit(candidate, run)
      })
      store.setRetentionCutoffMs(this.cutoff)
      this.store = store
      this.dataVersion = store.connection.pragma('data_version', { simple: true })
      this.cachedMessages = store.stateCounts().messages
      this.lastGeneration = readIndexGeneration(store.connection)
      this.toolPurge = new SessionSearchToolPurge(
        store.connection,
        () => this.closed,
        onMessagesChanged,
        this.onError
      )
      this.requestToolPurge()
      return
    }
    const observed = this.store.connection.pragma('data_version', { simple: true })
    if (observed !== this.dataVersion) {
      this.dataVersion = observed
      this.cachedMessages = this.store.stateCounts().messages
      this.onInvalidated()
      this.requestToolPurge()
    }
  }

  private requestToolPurge(): void {
    const purge = this.toolPurge
    if (!purge || this.closed) {
      return
    }
    const run = purge.request()
    this.toolPurgeRun = run
    void run.finally(() => {
      if (this.toolPurgeRun === run) {
        this.toolPurgeRun = null
      }
    })
  }

  committedStat(path: string): SessionCommittedStat | undefined {
    if (!this.store || this.closed) {
      return undefined
    }
    try {
      this.committedStatStmt ??= this.store.connection.prepare(
        `SELECT mtime_ms, size_bytes, CAST(dev AS REAL) AS dev, CAST(ino AS REAL) AS ino
         FROM files
         WHERE path = ? AND state = 'current' AND size_bytes IS NOT NULL AND byte_offset = size_bytes`
      )
      const row = this.committedStatStmt.get(path)
      if (!row || typeof row.mtime_ms !== 'number' || typeof row.size_bytes !== 'number') {
        return undefined
      }
      return {
        mtimeMs: row.mtime_ms,
        sizeBytes: row.size_bytes,
        identity:
          typeof row.dev === 'number' && typeof row.ino === 'number'
            ? { dev: row.dev, ino: row.ino }
            : null
      }
    } catch (error) {
      this.onError(error)
      return undefined
    }
  }

  indexedFile(path: string, identity: SessionSearchFileIdentity) {
    return this.store?.indexedFile(path, identity) ?? null
  }

  coversTranscript(candidate: SessionFileCandidate): boolean {
    return this.store?.coversTranscript(candidate) ?? false
  }

  resumableCursor(candidate: SessionFileCandidate): SessionSearchResumableCursor | null {
    return this.store?.resumableCursor(candidate) ?? null
  }

  beginWrite(
    candidate: SessionFileCandidate,
    mode: 'replace' | 'append',
    previousByteOffset: number,
    identity?: () => TranscriptSessionIdentity | null,
    indexing?: boolean,
    signal?: AbortSignal
  ): SessionSearchFileWrite | null {
    return (
      this.store?.beginWrite(candidate, mode, previousByteOffset, identity, indexing, signal) ??
      null
    )
  }

  private enqueueDeferredCommit(
    candidate: SessionFileCandidate,
    run: () => Promise<boolean>
  ): void {
    const path = candidate.file.path
    this.deferredCommitCounts.set(path, (this.deferredCommitCounts.get(path) ?? 0) + 1)
    this.deferredCommits = this.deferredCommits.then(async () => {
      try {
        const committed = await run()
        if (committed && !this.closed) {
          this.store?.writeCommitted(candidate)
        }
      } catch (error) {
        this.onError(error)
        if (!this.closed) {
          this.store?.setFileState(
            path,
            'failed',
            candidate.file.mtimeMs,
            failedReadStamp(candidate.file)
          )
        }
      } finally {
        const remaining = (this.deferredCommitCounts.get(path) ?? 1) - 1
        if (remaining <= 0) {
          this.deferredCommitCounts.delete(path)
        } else {
          this.deferredCommitCounts.set(path, remaining)
        }
      }
    })
  }

  writeCommitted(candidate: SessionFileCandidate): void {
    if (this.deferredCommitCounts.has(candidate.file.path)) {
      return
    }
    this.store?.writeCommitted(candidate)
  }

  reportWriteFailure(error: unknown): void {
    this.onError(error)
  }

  files(): SessionSearchFileRow[] {
    return this.store?.files() ?? []
  }

  filesByPaths(paths: readonly string[]): SessionSearchFileRow[] {
    return this.closed || !this.store ? [] : this.store.filesByPaths(paths)
  }

  filesPaged(signal?: AbortSignal): Promise<SessionSearchFileRow[]> {
    return this.closed || !this.store ? Promise.resolve([]) : this.store.filesPaged(signal)
  }

  recentRetirementPaths(args: SessionSearchRecentRetirementArgs): Promise<string[]> {
    return this.closed || !this.store ? Promise.resolve([]) : this.store.recentRetirementPaths(args)
  }

  setFileState(
    path: string,
    state: SessionSearchFileState,
    atMtimeMs?: number,
    failedStamp?: number
  ): void {
    this.store?.setFileState(path, state, atMtimeMs, failedStamp)
  }

  stateCounts(): SessionSearchStateCounts {
    return this.store?.stateCounts(this.cachedMessages) ?? EMPTY_COUNTS
  }

  removeFile(path: string): void {
    this.store?.removeFile(path)
  }

  updateAntigravitySessions(update: AntigravityColumnUpdate): Promise<boolean> {
    return this.store?.updateAntigravitySessions(update) ?? Promise.resolve(false)
  }

  async purgeOlderThan(cutoffMs: number | null, signal?: AbortSignal): Promise<void> {
    await this.prepare()
    await this.store?.purgeOlderThan(cutoffMs, signal)
  }

  async flush(): Promise<void> {
    await this.deferredCommits
    await yieldToEventLoop()
  }

  shrinkMemory(): void {
    if (this.closed || !this.store) {
      return
    }
    const db = this.store.rawConnection
    if (db.isTransaction) {
      return
    }
    try {
      db.pragma('shrink_memory')
    } catch {
      // Best-effort release of SQLite page cache.
    }
  }

  close(): void {
    if (this.closed) {
      return
    }
    this.closed = true
    this.committedStatStmt = null
    this.toolPurge = null
    const store = this.store
    this.store = null
    const pendingPurge = this.toolPurgeRun
    const pendingCommits = this.deferredCommits
    if (!store) {
      return
    }
    // Fence writes and orphan cleanup immediately so no new transactions start during teardown.
    store.stopBackgroundWork()
    // Wait for any yielding maintenance or deferred commit slice to observe `closed` before closing SQLite.
    this.retirement = Promise.allSettled([pendingPurge ?? Promise.resolve(), pendingCommits]).then(
      () => {
        store.close()
      }
    )
  }

  retired(): Promise<void> {
    return this.retirement
  }
}
