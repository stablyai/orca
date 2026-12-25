import type { StructuredAgentSessionLogger } from '../agent-session-wire/host/structured-agent-session-logger'
import { warmGitCheckpointIndex } from './git-checkpoint-capture'
import { checkpointWslDistro } from './git-checkpoint-env'
import { combineCheckpointSignals, type CheckpointTimeoutTracker } from './rewind-checkpoint-budget'

/** Stays below the scratch sweep age, so a running warm-up never loses its files. */
const INDEX_WARMUP_BUDGET_MS = 5 * 60_000
const MAX_REMEMBERED_WORKSPACES = 128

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
  /** How the last pass of a workspace ended, until a capture succeeds there. */
  private readonly outcomes = new Map<string, 'warmed' | 'failed'>()

  constructor(
    private readonly timeouts: CheckpointTimeoutTracker,
    private readonly logger: StructuredAgentSessionLogger
  ) {}

  start(target: WarmUpTarget): void {
    // WSL captures keep no index, so there is nothing to warm.
    if (this.running || checkpointWslDistro(target.cwd, target.wslDistro)) {
      return
    }
    // Until a capture succeeds, so a hopeless workspace is not hashed over and over.
    if (this.outcomes.get(target.lockKey) === 'failed') {
      return
    }
    const run: WarmUpRun = {
      ...target,
      abort: new AbortController(),
      captured: false,
      done: Promise.resolve()
    }
    this.running = run
    run.done = this.warm(run)
  }

  noteCaptured(lockKey: string): void {
    this.outcomes.delete(lockKey)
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
      // Lift the pause only once, or a workspace too slow even when warmed would hold back every message.
      if (this.outcomes.get(lockKey) !== 'warmed') {
        this.timeouts.clear(lockKey)
      }
      this.noteOutcome(run, 'warmed')
    } catch (error) {
      if (run.abort.signal.aborted) {
        return
      }
      this.noteOutcome(run, 'failed')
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

  private noteOutcome(run: WarmUpRun, outcome: 'warmed' | 'failed'): void {
    // A capture that succeeded meanwhile starts the workspace afresh.
    if (run.captured) {
      return
    }
    this.outcomes.delete(run.lockKey)
    if (this.outcomes.size >= MAX_REMEMBERED_WORKSPACES) {
      const oldest = this.outcomes.keys().next().value
      if (oldest !== undefined) {
        this.outcomes.delete(oldest)
      }
    }
    this.outcomes.set(run.lockKey, outcome)
  }
}
