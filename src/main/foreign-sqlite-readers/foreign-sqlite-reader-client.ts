import type { WorkerThreadFactory } from '../worker-threads/worker-thread-transport'
import { WorkerThreadRequestQueue } from '../worker-threads/worker-thread-request-queue'
import {
  cursorProfileReadFailure,
  parseCursorProfileReadResult,
  type CursorDesktopProfileReadResult
} from './cursor-profile-result'
import {
  openCodeBinderSessionsFailure,
  parseOpenCodeBinderSessions,
  type BinderSessionRow,
  type OpenCodeSessionCursor
} from './opencode-binder-sessions-result'
import type {
  CodexThreadRolloutLookup,
  ForeignSqliteReaderKind,
  ForeignSqliteReaderRequest,
  ForeignSqliteReaderResponse
} from './foreign-sqlite-reader-protocol'
import {
  openCodeGoStoredCredentialUnreadable,
  parseOpenCodeGoStoredCredential,
  type OpenCodeGoStoredCredentialRead
} from './opencode-go-credential-result'
import {
  openCodePromptFailureUnavailable,
  parseOpenCodePromptFailureResult,
  type OpenCodePromptFailureQuery,
  type OpenCodePromptFailureResult
} from './opencode-prompt-failure-result'

// Foreign SQLite opens can block on WAL rebuilds; isolate each reader so slow databases cannot stall main or peers.

const READ_TIMEOUT_MS: Record<ForeignSqliteReaderKind, number> = {
  // Allow margin beyond observed 4–6s WAL-index rebuilds.
  cursorProfile: 10_000,
  openCodeBinderSessions: 60_000,
  openCodePromptFailure: 2_000,
  // Same WAL-rebuild margin as Cursor; the usage poll waits on this read.
  openCodeGoCredential: 10_000,
  codexThreadRollout: 2_000
}
// Keep workers alive across nearby reads without pinning an idle isolate permanently.
const DEFAULT_IDLE_TEARDOWN_MS: Record<ForeignSqliteReaderKind, number> = {
  cursorProfile: 30_000,
  // Unchanged binder polls skip the worker via file stats, so 30s covers active bursts.
  openCodeBinderSessions: 30_000,
  openCodePromptFailure: 30_000,
  openCodeGoCredential: 30_000,
  codexThreadRollout: 30_000
}
const MAX_CONSECUTIVE_DEATHS = 2
const MAX_QUEUED_READS = 8

type LaneSettings = {
  workerFactory: WorkerThreadFactory
  log: (message: string) => void
  timeoutMs: number
  idleTeardownMs: number
  deadlineIncludesQueue?: boolean
  keepProcessAlive?: boolean
}

export class ForeignSqliteReaderLane<T> {
  private readonly queue: WorkerThreadRequestQueue<
    ForeignSqliteReaderRequest,
    ForeignSqliteReaderResponse
  >
  private readonly inFlight = new Map<string, Promise<{ ok: boolean; value: T }>>()

  constructor(
    private readonly kind: ForeignSqliteReaderKind,
    private readonly parse: (value: unknown) => T | null,
    private readonly failure: () => T,
    private readonly settings: LaneSettings
  ) {
    this.queue = new WorkerThreadRequestQueue({
      factory: settings.workerFactory,
      idleTeardownMs: settings.idleTeardownMs,
      maxConsecutiveDeaths: MAX_CONSECUTIVE_DEATHS,
      queueCap: {
        maxQueuedCalls: MAX_QUEUED_READS,
        describeFull: () => `Foreign SQLite reader ${kind} queue is full`
      },
      // A timed-out read can still be inside SQLite; never start a second thread beside it.
      awaitRetirement: true,
      createUnavailableError: (message) => new Error(message),
      describeTimeout: (ms) => `Foreign SQLite reader ${kind} timed out after ${ms}ms`,
      describeExit: (code) => `Foreign SQLite reader ${kind} exited with code ${code}`,
      describeCrashLoop: (lastError) =>
        `Foreign SQLite reader ${kind} crashed repeatedly (${lastError})`,
      onUnavailable: (err) =>
        settings.log(`Foreign SQLite reader ${kind} worker unavailable: ${errorText(err)}`)
    })
  }

  /** Concurrent reads share a key, so it must encode every input that can change the result. */
  read(
    key: string,
    buildRequest: (id: number) => ForeignSqliteReaderRequest,
    signal?: AbortSignal
  ): Promise<T> {
    return this.readWithStatus(key, buildRequest, signal).then((result) => result.value)
  }

  readWithStatus(
    key: string,
    buildRequest: (id: number) => ForeignSqliteReaderRequest,
    signal?: AbortSignal
  ): Promise<{ ok: boolean; value: T }> {
    const pending = this.inFlight.get(key)
    if (pending) {
      return pending
    }
    const read = this.dispatch(buildRequest, signal).finally(() => {
      this.inFlight.delete(key)
    })
    this.inFlight.set(key, read)
    return read
  }

  dispose(): void {
    this.queue.dispose()
    this.inFlight.clear()
  }

  private async dispatch(
    buildRequest: (id: number) => ForeignSqliteReaderRequest,
    signal?: AbortSignal
  ): Promise<{ ok: boolean; value: T }> {
    const { kind, settings } = this
    const deadline = settings.deadlineIncludesQueue ? new AbortController() : undefined
    const timer = deadline ? setTimeout(() => deadline.abort(), settings.timeoutMs) : undefined
    if (!settings.keepProcessAlive) {
      timer?.unref()
    }
    try {
      const requestSignal =
        deadline && signal
          ? AbortSignal.any([deadline.signal, signal])
          : (deadline?.signal ?? signal)
      const response = await this.queue.dispatch(buildRequest, settings.timeoutMs, requestSignal)
      if (!response.ok) {
        settings.log(`Foreign SQLite reader ${kind} failed: ${response.error}`)
        return { ok: false, value: this.failure() }
      }
      const value = this.parse(response.value)
      if (value === null) {
        settings.log(`Foreign SQLite reader ${kind} returned a malformed result.`)
        return { ok: false, value: this.failure() }
      }
      return { ok: true, value }
    } catch (err) {
      // A failed worker read must never fall back to blocking the main thread.
      if (!signal?.aborted) {
        settings.log(`Foreign SQLite reader ${kind} did not answer: ${errorText(err)}`)
      }
      return { ok: false, value: this.failure() }
    } finally {
      clearTimeout(timer)
    }
  }
}

export class ForeignSqliteReaderClient {
  private readonly cursorProfile: ForeignSqliteReaderLane<CursorDesktopProfileReadResult>
  private readonly openCodeBinderSessions: ForeignSqliteReaderLane<BinderSessionRow[]>
  private readonly openCodePromptFailure: ForeignSqliteReaderLane<OpenCodePromptFailureResult>
  private readonly openCodeGoCredential: ForeignSqliteReaderLane<OpenCodeGoStoredCredentialRead>
  private readonly codexThreadRollout: ForeignSqliteReaderLane<{ path: string | null }>

  constructor(options: {
    workerFactory: WorkerThreadFactory
    log?: (message: string) => void
    timeoutMs?: number
    idleTeardownMs?: Partial<Record<ForeignSqliteReaderKind, number>>
  }) {
    const settings = (kind: ForeignSqliteReaderKind): LaneSettings => ({
      workerFactory: options.workerFactory,
      log: options.log ?? ((message: string) => console.warn(message)),
      timeoutMs: options.timeoutMs ?? READ_TIMEOUT_MS[kind],
      idleTeardownMs: options.idleTeardownMs?.[kind] ?? DEFAULT_IDLE_TEARDOWN_MS[kind]
    })
    this.cursorProfile = new ForeignSqliteReaderLane(
      'cursorProfile',
      parseCursorProfileReadResult,
      cursorProfileReadFailure,
      settings('cursorProfile')
    )
    this.openCodeBinderSessions = new ForeignSqliteReaderLane(
      'openCodeBinderSessions',
      parseOpenCodeBinderSessions,
      openCodeBinderSessionsFailure,
      settings('openCodeBinderSessions')
    )
    this.openCodePromptFailure = new ForeignSqliteReaderLane(
      'openCodePromptFailure',
      parseOpenCodePromptFailureResult,
      openCodePromptFailureUnavailable,
      { ...settings('openCodePromptFailure'), deadlineIncludesQueue: true }
    )
    // A failed read must stay distinct from absence: it withholds OPENCODE_API_KEY.
    this.openCodeGoCredential = new ForeignSqliteReaderLane(
      'openCodeGoCredential',
      parseOpenCodeGoStoredCredential,
      openCodeGoStoredCredentialUnreadable,
      settings('openCodeGoCredential')
    )
    this.codexThreadRollout = new ForeignSqliteReaderLane(
      'codexThreadRollout',
      (value) => {
        const path = (value as { path?: unknown } | null)?.path
        return typeof path === 'string' || path === null ? { path } : null
      },
      () => ({ path: null }),
      { ...settings('codexThreadRollout'), deadlineIncludesQueue: true, keepProcessAlive: true }
    )
  }

  readCursorProfile(dbPath: string): Promise<CursorDesktopProfileReadResult> {
    return this.cursorProfile.read(dbPath, (id) => ({ id, kind: 'cursorProfile', dbPath }))
  }

  /** Return oldest-first sessions after cursor, or [] if the worker cannot answer. */
  readOpenCodeBinderSessions(
    dbPath: string,
    cursor: OpenCodeSessionCursor
  ): Promise<BinderSessionRow[]> {
    return this.readOpenCodeBinderSessionsWithStatus(dbPath, cursor).then((result) => result.value)
  }

  readOpenCodeBinderSessionsWithStatus(
    dbPath: string,
    cursor: OpenCodeSessionCursor
  ): Promise<{ ok: boolean; value: BinderSessionRow[] }> {
    // A restarted poll must not deduplicate against an older cursor still in flight.
    const key = JSON.stringify([dbPath, cursor.ms, cursor.id])
    return this.openCodeBinderSessions.readWithStatus(key, (id) => ({
      id,
      kind: 'openCodeBinderSessions',
      dbPath,
      cursor: { ms: cursor.ms, id: cursor.id }
    }))
  }

  dispose(): void {
    this.cursorProfile.dispose()
    this.openCodeBinderSessions.dispose()
    this.openCodePromptFailure.dispose()
    this.openCodeGoCredential.dispose()
    this.codexThreadRollout.dispose()
  }

  async readCodexThreadRollout(
    query: CodexThreadRolloutLookup,
    signal?: AbortSignal
  ): Promise<string | null> {
    const result = await this.codexThreadRollout.read(
      query.snapshotPath,
      (id) => ({
        id,
        kind: 'codexThreadRollout',
        ...query
      }),
      signal
    )
    return result.path
  }

  readOpenCodeGoCredential(dbPath: string): Promise<OpenCodeGoStoredCredentialRead> {
    return this.openCodeGoCredential.read(dbPath, (id) => ({
      id,
      kind: 'openCodeGoCredential',
      dbPath
    }))
  }

  readOpenCodePromptFailure(
    query: OpenCodePromptFailureQuery
  ): Promise<OpenCodePromptFailureResult> {
    const key = JSON.stringify([query.dbPath, query.sessionId, query.startedAt, query.failedAt])
    return this.openCodePromptFailure.read(key, (id) => ({
      id,
      kind: 'openCodePromptFailure',
      ...query
    }))
  }
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}
