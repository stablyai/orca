import { aborted } from 'node:util'
import { PrioritySemaphore } from '../../shared/concurrency/priority-semaphore'
import type { WorkerThreadFactory } from '../worker-threads/worker-thread-transport'
import { WorkerThreadRequestQueue } from '../worker-threads/worker-thread-request-queue'
import type {
  ForeignSqliteReaderKind,
  ForeignSqliteReaderRequest,
  ForeignSqliteReaderResponse
} from './foreign-sqlite-reader-protocol'

export const READ_TIMEOUT_MS: Record<ForeignSqliteReaderKind, number> = {
  // Allow margin beyond observed 4–6s WAL-index rebuilds.
  cursorProfile: 10_000,
  openCodeBinderSessions: 60_000,
  openCodePromptFailure: 2_000,
  // Same WAL-rebuild margin as Cursor; the usage poll waits on this read.
  openCodeGoCredential: 10_000,
  codexStateThreadInfo: 10_000,
  codexThreadGoalStatus: 2_000,
  // Lists the home and sessions/ besides the SQLite open; a WSL home crosses a busy 9P.
  codexStateDbBackfill: 20_000,
  codexStateDbIndexedThreads: 20_000,
  // Browser History DBs can be large; allow extra time for WAL snapshot + query.
  browserHistory: 20_000,
  // Detects every browser profile and snapshots each cookie database.
  browserSiteCookieSource: 20_000
}
// Keep workers alive across nearby reads without pinning an idle isolate permanently.
export const DEFAULT_IDLE_TEARDOWN_MS = 30_000

const MAX_CONSECUTIVE_DEATHS = 2
const MAX_QUEUED_READS = 8

type ProbeResult<T> = { value: T } | { cache: (value: T) => void } | undefined
type PresenceCheck<T> = () => Promise<ProbeResult<T>>

// Probes issue one filesystem call at a time. Leave half of libuv's default pool free.
const presencePermits = new PrioritySemaphore(2)
const activeProbes = new Set<AbortSignal>()

async function checkPresence<T>(
  probe: PresenceCheck<T>,
  signal: AbortSignal
): Promise<ProbeResult<T>> {
  // Fall through to the isolated worker if a mount has stalled or the queue is full.
  if (
    presencePermits.pendingCount >= MAX_QUEUED_READS ||
    [...activeProbes].some((s) => s.aborted)
  ) {
    return undefined
  }
  const release = await presencePermits.acquire(0, signal)
  activeProbes.add(signal)
  try {
    signal.throwIfAborted()
    return await probe()
  } finally {
    // Only the actual I/O settling can release the permit, even after the caller timed out.
    activeProbes.delete(signal)
    release()
  }
}

export type ForeignSqliteReaderLaneSettings = {
  workerFactory: WorkerThreadFactory
  log: (message: string) => void
  timeoutMs: number
  idleTeardownMs: number
  deadlineIncludesQueue?: boolean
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
    private readonly settings: ForeignSqliteReaderLaneSettings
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
    presence?: PresenceCheck<T>
  ): Promise<T> {
    return this.readWithStatus(key, buildRequest, presence).then((result) => result.value)
  }

  readWithStatus(
    key: string,
    buildRequest: (id: number) => ForeignSqliteReaderRequest,
    presence?: PresenceCheck<T>
  ): Promise<{ ok: boolean; value: T }> {
    const pending = this.inFlight.get(key)
    if (pending) {
      return pending
    }
    const read = this.dispatch(buildRequest, presence).finally(() => {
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
    presence?: PresenceCheck<T>
  ): Promise<{ ok: boolean; value: T }> {
    const { kind, settings } = this
    const deadline = presence || settings.deadlineIncludesQueue ? new AbortController() : undefined
    const timer = deadline ? setTimeout(() => deadline.abort(), settings.timeoutMs) : undefined
    timer?.unref()
    try {
      // A mounted directory can stall before dispatch. Share one budget with queueing and SQLite.
      let cache: ((value: T) => void) | undefined
      if (presence && deadline) {
        const probe = await Promise.race([
          checkPresence(presence, deadline.signal),
          aborted(deadline.signal, deadline)
        ])
        deadline.signal.throwIfAborted()
        if (probe && 'value' in probe) {
          return { ok: true, value: probe.value }
        }
        cache = probe?.cache
      }
      const response = await this.queue.dispatch(buildRequest, settings.timeoutMs, deadline?.signal)
      if (!response.ok) {
        settings.log(`Foreign SQLite reader ${kind} failed: ${response.error}`)
        return { ok: false, value: this.failure() }
      }
      const value = this.parse(response.value)
      if (value === null) {
        settings.log(`Foreign SQLite reader ${kind} returned a malformed result.`)
        return { ok: false, value: this.failure() }
      }
      cache?.(value)
      return { ok: true, value }
    } catch (err) {
      // A failed worker read must never fall back to blocking the main thread.
      settings.log(`Foreign SQLite reader ${kind} did not answer: ${errorText(err)}`)
      return { ok: false, value: this.failure() }
    } finally {
      clearTimeout(timer)
    }
  }
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}
