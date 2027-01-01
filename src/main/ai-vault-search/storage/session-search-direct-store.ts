import { setImmediate as yieldToEventLoop } from 'node:timers/promises'
import { createAiVaultScanCancelledError } from '../../ai-vault/scan-lifecycle/ai-vault-scan-cancellation'
import type { SessionCommittedStat } from '../../ai-vault/discovery/session-discovery-stat-cache'
import type { SessionFileCandidate } from '../../ai-vault/session-scanner-types'
import type { TranscriptSessionIdentity } from '../../ai-vault/transcripts/session-transcript-consumers'
import type { SqliteRow } from '../../sqlite/sqlite-statement'
import type SyncDatabase from '../../sqlite/sync-database'
import type { SessionSearchFileIdentity } from './session-search-file-cursor'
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
const STAT_DIR_CACHE_MAX_DIRS = 32
const STAT_DIR_CACHE_MAX_ROWS_PER_DIR = 4_096
const STAT_DIR_CACHE_MAX_TOTAL_ROWS = 8_192
const COMMITTED_STAT_COLUMNS =
  'mtime_ms, size_bytes, CAST(dev AS REAL) AS dev, CAST(ino AS REAL) AS ino'
const COMMITTED_STAT_FILTER =
  "state = 'current' AND size_bytes IS NOT NULL AND byte_offset = size_bytes"

function statDirRange(path: string): { prefix: string; upper: string } | null {
  const lastSep = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  if (lastSep <= 0) {
    return null
  }
  return {
    prefix: path.slice(0, lastSep + 1),
    upper: `${path.slice(0, lastSep)}${String.fromCharCode(path.charCodeAt(lastSep) + 1)}`
  }
}

function mapCommittedStat(row: SqliteRow | undefined): SessionCommittedStat | undefined {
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
  private committedDirStmt: ReturnType<SyncDatabase['prepare']> | null = null
  // Per-pass directory prefix cache avoids repeated point queries during discovery walks.
  private readonly statDirCache = new Map<string, Map<string, SessionCommittedStat> | null>()
  private statDirCacheRows = 0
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
      this.clearStatDirCache()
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
      const range = statDirRange(path)
      if (range) {
        let bucket = this.statDirCache.get(range.prefix)
        if (bucket === undefined) {
          bucket = this.loadCommittedStatDir(this.store, range.prefix, range.upper)
          this.cacheStatDir(range.prefix, bucket)
        } else {
          this.statDirCache.delete(range.prefix)
          this.statDirCache.set(range.prefix, bucket)
        }
        if (bucket !== null) {
          return bucket.get(path)
        }
      }
      this.committedStatStmt ??= this.store.connection.prepare(
        `SELECT ${COMMITTED_STAT_COLUMNS} FROM files WHERE path = ? AND ${COMMITTED_STAT_FILTER}`
      )
      return mapCommittedStat(this.committedStatStmt.get(path))
    } catch (error) {
      this.onError(error)
      return undefined
    }
  }

  private loadCommittedStatDir(
    store: SessionSearchStore,
    prefix: string,
    upper: string
  ): Map<string, SessionCommittedStat> | null {
    this.committedDirStmt ??= store.connection.prepare(
      `SELECT path, ${COMMITTED_STAT_COLUMNS} FROM files
       WHERE path >= ? AND path < ? AND ${COMMITTED_STAT_FILTER} LIMIT ?`
    )
    const rows = this.committedDirStmt.all(prefix, upper, STAT_DIR_CACHE_MAX_ROWS_PER_DIR + 1)
    if (rows.length > STAT_DIR_CACHE_MAX_ROWS_PER_DIR) {
      return null
    }
    const bucket = new Map<string, SessionCommittedStat>()
    for (const row of rows) {
      const path = typeof row.path === 'string' ? row.path : null
      const stat = path ? mapCommittedStat(row) : undefined
      if (
        path &&
        stat &&
        !path.includes('/', prefix.length) &&
        !path.includes('\\', prefix.length)
      ) {
        bucket.set(path, stat)
      }
    }
    return bucket
  }

  private cacheStatDir(prefix: string, bucket: Map<string, SessionCommittedStat> | null): void {
    this.dropStatDir(prefix)
    const added = bucket?.size ?? 0
    while (
      this.statDirCache.size >= STAT_DIR_CACHE_MAX_DIRS ||
      (this.statDirCache.size > 0 && this.statDirCacheRows + added > STAT_DIR_CACHE_MAX_TOTAL_ROWS)
    ) {
      const oldest = this.statDirCache.keys().next().value
      if (oldest === undefined) {
        break
      }
      this.dropStatDir(oldest)
    }
    this.statDirCache.set(prefix, bucket)
    this.statDirCacheRows += added
  }

  private dropStatDir(prefix: string | undefined): void {
    if (!prefix) {
      return
    }
    const existing = this.statDirCache.get(prefix)
    if (existing !== undefined) {
      this.statDirCacheRows -= existing?.size ?? 0
      this.statDirCache.delete(prefix)
    }
  }

  private clearStatDirCache(): void {
    this.statDirCache.clear()
    this.statDirCacheRows = 0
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
    this.dropStatDir(statDirRange(candidate.file.path)?.prefix)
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
          this.dropStatDir(statDirRange(path)?.prefix)
          this.store?.writeCommitted(candidate)
        }
      } catch (error) {
        this.onError(error)
        if (!this.closed) {
          this.dropStatDir(statDirRange(path)?.prefix)
          this.store?.setFileState(path, 'failed', candidate.file.mtimeMs)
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
    this.dropStatDir(statDirRange(candidate.file.path)?.prefix)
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

  setFileState(path: string, state: SessionSearchFileState, atMtimeMs?: number): void {
    this.dropStatDir(statDirRange(path)?.prefix)
    this.store?.setFileState(path, state, atMtimeMs)
  }

  stateCounts(): SessionSearchStateCounts {
    return this.store?.stateCounts(this.cachedMessages) ?? EMPTY_COUNTS
  }

  removeFile(path: string): void {
    this.dropStatDir(statDirRange(path)?.prefix)
    this.store?.removeFile(path)
  }

  updateAntigravitySessions(update: AntigravityColumnUpdate): Promise<boolean> {
    return this.store?.updateAntigravitySessions(update) ?? Promise.resolve(false)
  }

  async purgeOlderThan(cutoffMs: number | null, signal?: AbortSignal): Promise<void> {
    await this.prepare()
    await this.store?.purgeOlderThan(cutoffMs, signal)
    this.clearStatDirCache()
  }

  async flush(): Promise<void> {
    await this.deferredCommits
    await yieldToEventLoop()
  }

  shrinkMemory(): void {
    this.clearStatDirCache()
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
    this.committedDirStmt = null
    this.clearStatDirCache()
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
