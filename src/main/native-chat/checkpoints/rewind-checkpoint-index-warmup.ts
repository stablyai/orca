import type { StructuredAgentSessionLogger } from '../agent-session-wire/host/structured-agent-session-logger'
import { warmGitCheckpointIndex } from './git-checkpoint-capture'
import { checkpointWslDistro } from './git-checkpoint-env'
import { combineCheckpointSignals, type CheckpointTimeoutTracker } from './rewind-checkpoint-budget'

/** Stays below the scratch sweep age, so a running warm-up never loses its files. */
const INDEX_WARMUP_BUDGET_MS = 5 * 60_000
const MAX_TRIED = 128

type RunningWarmUp = {
  sessionId: string
  abort: AbortController
  captured: boolean
  settled: Promise<void>
}

const triedKey = (sessionId: string, lockKey: string) => `${sessionId}\0${lockKey}`

/** Finishes in the background the hashing a turn had no time for, so later turns fit their budget. */
export class RewindCheckpointIndexWarmer {
  /** One at a time per workspace. */
  private readonly running = new Map<string, RunningWarmUp>()
  /**
   * One try per chat and workspace until a capture succeeds, so a hopeless one is not hashed over
   * and over. Per chat, because a chat cannot use the index kept for another.
   */
  private readonly tried = new Set<string>()
  private readonly stopped = new Set<string>()

  constructor(
    private readonly timeouts: CheckpointTimeoutTracker,
    private readonly logger: StructuredAgentSessionLogger
  ) {}

  start(input: {
    sessionId: string
    cwd: string
    wslDistro: string | null
    checkpointRef: string
    lockKey: string
  }): void {
    const { sessionId, cwd, wslDistro, checkpointRef, lockKey } = input
    const key = triedKey(sessionId, lockKey)
    if (
      this.running.has(lockKey) ||
      this.tried.has(key) ||
      this.stopped.has(sessionId) ||
      // WSL captures keep no index, so there is nothing to warm.
      checkpointWslDistro(cwd, wslDistro)
    ) {
      return
    }
    this.noteTried(key)
    const abort = new AbortController()
    const budget = combineCheckpointSignals(abort.signal, INDEX_WARMUP_BUDGET_MS)
    const settled = warmGitCheckpointIndex(
      {
        cwd,
        wslDistro,
        signal: budget.signal,
        timeoutMs: INDEX_WARMUP_BUDGET_MS,
        admissionTier: 'background'
      },
      checkpointRef
    )
      .then(
        () => this.timeouts.clear(lockKey),
        (error: unknown) => {
          if (abort.signal.aborted) {
            this.tried.delete(key)
            return
          }
          this.logger.warn('warming the rewind checkpoint index failed', {
            scope: 'rewind-checkpoint-index-warmup',
            sessionId,
            cwd,
            timedOut: budget.timedOut(),
            error
          })
        }
      )
      .finally(() => {
        budget.cleanup()
        this.running.delete(lockKey)
        if (entry.captured) {
          this.tried.delete(key)
        }
      })
    const entry: RunningWarmUp = { sessionId, abort, captured: false, settled }
    this.running.set(lockKey, entry)
  }

  noteCaptured(sessionId: string, lockKey: string): void {
    const entry = this.running.get(lockKey)
    if (entry?.sessionId === sessionId) {
      entry.captured = true
    } else {
      this.tried.delete(triedKey(sessionId, lockKey))
    }
  }

  /** Runs `cleanup` once the chat's warm-ups ended, so none saves an index after it. */
  async whileStopped<T>(sessionId: string, cleanup: () => Promise<T>): Promise<T> {
    this.stopped.add(sessionId)
    try {
      const own = [...this.running.values()].filter((entry) => entry.sessionId === sessionId)
      for (const entry of own) {
        entry.abort.abort()
      }
      await Promise.all(own.map((entry) => entry.settled))
      return await cleanup()
    } finally {
      this.stopped.delete(sessionId)
    }
  }

  private noteTried(key: string): void {
    if (this.tried.size >= MAX_TRIED) {
      const oldest = this.tried.values().next().value
      if (oldest !== undefined) {
        this.tried.delete(oldest)
      }
    }
    this.tried.add(key)
  }
}
