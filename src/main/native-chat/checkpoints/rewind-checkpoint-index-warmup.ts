import type { StructuredAgentSessionLogger } from '../agent-session-wire/host/structured-agent-session-logger'
import { warmGitCheckpointIndex } from './git-checkpoint-capture'
import { checkpointWslDistro } from './git-checkpoint-env'
import { combineCheckpointSignals, type CheckpointTimeoutTracker } from './rewind-checkpoint-budget'

/** Stays below the scratch sweep age, so a running warm-up never loses its files. */
const INDEX_WARMUP_BUDGET_MS = 5 * 60_000
const MAX_TRIED_WORKSPACES = 128

/** Finishes in the background the hashing a turn had no time for, so later turns fit their budget. */
export class RewindCheckpointIndexWarmer {
  private readonly running = new Map<string, { sessionId: string; abort: AbortController }>()
  /** One try per workspace until a capture succeeds, so a hopeless one is not hashed over and over. */
  private readonly tried = new Set<string>()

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
    // WSL captures keep no index, so there is nothing to warm.
    if (this.tried.has(lockKey) || checkpointWslDistro(cwd, wslDistro)) {
      return
    }
    this.noteTried(lockKey)
    const abort = new AbortController()
    const budget = combineCheckpointSignals(abort.signal, INDEX_WARMUP_BUDGET_MS)
    this.running.set(lockKey, { sessionId, abort })
    void warmGitCheckpointIndex(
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
            this.tried.delete(lockKey)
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
      })
  }

  noteCaptured(lockKey: string): void {
    if (!this.running.has(lockKey)) {
      this.tried.delete(lockKey)
    }
  }

  stopSession(sessionId: string): void {
    for (const entry of this.running.values()) {
      if (entry.sessionId === sessionId) {
        entry.abort.abort()
      }
    }
  }

  private noteTried(lockKey: string): void {
    if (this.tried.size >= MAX_TRIED_WORKSPACES) {
      const oldest = this.tried.values().next().value
      if (oldest !== undefined) {
        this.tried.delete(oldest)
      }
    }
    this.tried.add(lockKey)
  }
}
