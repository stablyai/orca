import type { StructuredAgentSessionLogger } from '../agent-session-wire/host/structured-agent-session-logger'
import { warmGitCheckpointIndex } from './git-checkpoint-capture'
import { checkpointWslDistro } from './git-checkpoint-env'
import { combineCheckpointSignals, type CheckpointTimeoutTracker } from './rewind-checkpoint-budget'

/** Stays below the scratch sweep age, so a running warm-up never loses its files. */
const INDEX_WARMUP_BUDGET_MS = 5 * 60_000
const MAX_REMEMBERED_WORKSPACES = 128
/** Two, so files added after the first pass still get theirs. Each pass can copy large files into `.git`. */
const MAX_PASSES_WITHOUT_CAPTURE = 2

type WarmUpTarget = {
  sessionId: string
  cwd: string
  wslDistro: string | null
  checkpointRef: string
  lockKey: string
}

type WarmUpRun = WarmUpTarget & { abort: AbortController; captured: boolean; done: Promise<void> }

/** Finishes in the background the hashing a turn had no time for, so later turns fit their budget. */
export class RewindCheckpointIndexWarmer {
  /** One at a time: a pass keeps a Git slot, a CPU core and the disk busy for minutes. */
  private running: WarmUpRun | null = null
  /** Passes a workspace has left until a capture succeeds there; absent before its first. */
  private readonly passesLeft = new Map<string, number>()

  constructor(
    private readonly timeouts: CheckpointTimeoutTracker,
    private readonly logger: StructuredAgentSessionLogger
  ) {}

  /** Resolves when the pass it started ends, or at once when it starts none. */
  start(target: WarmUpTarget): Promise<void> {
    // WSL captures keep no index, so there is nothing to warm.
    if (this.running || checkpointWslDistro(target.cwd, target.wslDistro)) {
      return Promise.resolve()
    }
    if (this.passesLeft.get(target.lockKey) === 0) {
      return Promise.resolve()
    }
    const run: WarmUpRun = {
      ...target,
      abort: new AbortController(),
      captured: false,
      done: Promise.resolve()
    }
    this.running = run
    run.done = this.warm(run)
    return run.done
  }

  noteCaptured(lockKey: string): void {
    this.passesLeft.delete(lockKey)
    if (this.running?.lockKey === lockKey) {
      this.running.captured = true
    }
  }

  /** Resolves once the session's pass can no longer write an index. */
  async stopSession(sessionId: string): Promise<void> {
    if (this.running?.sessionId === sessionId) {
      this.running.abort.abort()
      await this.running.done
    }
  }

  private async warm(run: WarmUpRun): Promise<void> {
    const { sessionId, cwd, wslDistro, checkpointRef, lockKey } = run
    const budget = combineCheckpointSignals(run.abort.signal, INDEX_WARMUP_BUDGET_MS)
    try {
      await warmGitCheckpointIndex(
        {
          cwd,
          wslDistro,
          signal: budget.signal,
          timeoutMs: INDEX_WARMUP_BUDGET_MS,
          admissionTier: 'background'
        },
        checkpointRef
      )
      const passesLeft = this.passesLeft.get(lockKey)
      // Lift the pause only once, or a workspace too slow even when warmed would hold back every message.
      if (passesLeft === undefined) {
        this.timeouts.clear(lockKey)
      }
      this.notePassesLeft(run, (passesLeft ?? MAX_PASSES_WITHOUT_CAPTURE) - 1)
    } catch (error) {
      if (run.abort.signal.aborted) {
        return
      }
      this.notePassesLeft(run, 0)
      this.logger.warn('warming the rewind checkpoint index failed', {
        scope: 'rewind-checkpoint-index-warmup',
        sessionId,
        cwd,
        timedOut: budget.timedOut(),
        error
      })
    } finally {
      budget.cleanup()
      this.running = null
    }
  }

  private notePassesLeft(run: WarmUpRun, passesLeft: number): void {
    // A capture that succeeded meanwhile starts the workspace afresh.
    if (run.captured) {
      return
    }
    this.passesLeft.delete(run.lockKey)
    if (this.passesLeft.size >= MAX_REMEMBERED_WORKSPACES) {
      const oldest = this.passesLeft.keys().next().value
      if (oldest !== undefined) {
        this.passesLeft.delete(oldest)
      }
    }
    this.passesLeft.set(run.lockKey, passesLeft)
  }
}
