import { BoundedMap } from '#shared/collections/bounded-map'
import type { StructuredAgentSessionLogger } from '../agent-session-wire/host/structured-agent-session-logger'
import { warmGitCheckpointIndex } from './git/git-checkpoint-capture'
import { CheckpointDiskSpaceError } from './git/git-checkpoint-disk-space'
import { checkpointWslDistro } from './git/git-checkpoint-env'
import { combineCheckpointSignals, type CheckpointTimeoutTracker } from './rewind-checkpoint-budget'
import { withCheckpointGitCause } from './rewind-checkpoint-git-cause'
import { resolveWorkspaceScope, workspaceScopesOverlap } from './rewind-checkpoint-workspace-scope'

/** Stays below the scratch sweep age, so a running warm-up never loses its files. */
const INDEX_WARMUP_BUDGET_MS = 5 * 60_000
const MAX_REMEMBERED = 128
/** Two, so files added after the first pass still get theirs. Each pass can copy large files into `.git`. */
const MAX_PASSES_WITHOUT_CAPTURE = 2
/** Besides the largest pass, so gigabytes of new files still fit but not a copy of each rewrite. */
const MAX_REPEATED_BYTES = 2 * 1024 ** 3

type WarmUpTarget = {
  sessionId: string
  cwd: string
  wslDistro: string | null
  checkpointRef: string
  lockKey: string
}

type ChatPasses = { left: number; pauseLifted: boolean }

type StoredBytes = { total: number; largest: number; spent: boolean }

type WarmUpRun = WarmUpTarget & { abort: AbortController; done: Promise<void> }

const passesKey = (target: Pick<WarmUpTarget, 'sessionId' | 'lockKey'>): string =>
  `${target.sessionId}\0${target.lockKey}`

/** Finishes in the background the hashing a turn had no time for, so later turns fit their budget. */
export class RewindCheckpointIndexWarmer {
  /** One at a time: a pass keeps a Git slot, a CPU core and the disk busy for minutes. */
  private running: WarmUpRun | null = null
  /** Per chat and workspace, as each chat keeps its own index; absent before its first pass. */
  private readonly passes = new BoundedMap<string, ChatPasses>({ maxEntries: MAX_REMEMBERED })
  /** Workspaces a pass is too short for or does not help, so no other chat hashes them either. */
  private readonly tooSlow = new BoundedMap<string, true>({ maxEntries: MAX_REMEMBERED })
  /** What passes of all chats added to `.git` for a workspace; a successful capture frees none of it. */
  private readonly stored = new BoundedMap<string, StoredBytes>({ maxEntries: MAX_REMEMBERED })
  private disposed = false

  constructor(
    private readonly timeouts: CheckpointTimeoutTracker,
    private readonly logger: StructuredAgentSessionLogger,
    private readonly maxRepeatedBytes = MAX_REPEATED_BYTES,
    private readonly shouldWarm?: (sessionId: string) => boolean
  ) {}

  /** Resolves when the pass it started ends, or at once when it starts none. */
  start(target: WarmUpTarget): Promise<void> {
    // WSL captures keep no index, so there is nothing to warm.
    if (
      this.disposed ||
      this.running ||
      this.shouldWarm?.(target.sessionId) === false ||
      checkpointWslDistro(target.cwd, target.wslDistro)
    ) {
      return Promise.resolve()
    }
    if (this.passes.get(passesKey(target))?.left === 0) {
      this.tooSlow.set(target.lockKey, true)
    }
    if (this.tooSlow.has(target.lockKey) || this.stored.get(target.lockKey)?.spent) {
      return Promise.resolve()
    }
    const run: WarmUpRun = {
      ...target,
      abort: new AbortController(),
      done: Promise.resolve()
    }
    this.running = run
    run.done = withCheckpointGitCause('checkpoint-warmup', () => this.warm(run))
    return run.done
  }

  noteCaptured(sessionId: string, lockKey: string): void {
    this.passes.delete(passesKey({ sessionId, lockKey }))
    this.tooSlow.delete(lockKey)
    // The capture kept its own index, which an older one from the pass would replace.
    if (this.running?.lockKey === lockKey && this.running.sessionId === sessionId) {
      this.running.abort.abort()
    }
  }

  /** Resolves once a pass of these chats can no longer write an index and its Git child has exited. */
  async stopSessions(sessionIds: readonly string[]): Promise<void> {
    if (this.running && sessionIds.includes(this.running.sessionId)) {
      await this.stop(this.running)
    }
  }

  /** Aborts an active pass whose session now has pre-turn rewind checkpoints disabled. */
  cancelDisabledPass(): void {
    const run = this.running
    if (run && this.shouldWarm?.(run.sessionId) === false) {
      run.abort.abort()
    }
  }

  /** Like `stopSessions`, for any chat's pass that reads files of this workspace. */
  async stopInWorkspace(cwd: string, wslDistro: string | null): Promise<void> {
    const run = this.running
    if (!run) {
      return
    }
    const [scope, hashed] = await Promise.all([
      resolveWorkspaceScope(cwd, wslDistro),
      resolveWorkspaceScope(run.cwd, run.wslDistro)
    ])
    if (workspaceScopesOverlap(scope, hashed)) {
      await this.stop(run)
    }
  }

  private mayStore(lockKey: string, bytes: number): boolean {
    const before = this.stored.get(lockKey) ?? { total: 0, largest: 0, spent: false }
    const total = before.total + bytes
    const largest = Math.max(before.largest, bytes)
    const spent = total - largest > this.maxRepeatedBytes
    this.stored.set(lockKey, spent ? { ...before, spent } : { total, largest, spent })
    return !spent
  }

  private stop(run: WarmUpRun): Promise<void> {
    run.abort.abort()
    return run.done
  }

  /** Does not wait: Git deleting gigabytes of temporary objects must not hold up a quit. */
  dispose(): void {
    this.disposed = true
    this.running?.abort.abort()
  }

  private async warm(run: WarmUpRun): Promise<void> {
    const { sessionId, cwd, wslDistro, checkpointRef, lockKey } = run
    const passes = this.passes.get(passesKey(run)) ?? {
      left: MAX_PASSES_WITHOUT_CAPTURE,
      pauseLifted: false
    }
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
        checkpointRef,
        (bytes) => this.mayStore(lockKey, bytes)
      )
      // Lift the pause only once, or a workspace too slow even when warmed would hold back every message.
      if (!passes.pauseLifted) {
        this.timeouts.clear(lockKey)
      }
      this.passes.set(passesKey(run), { left: passes.left - 1, pauseLifted: true })
    } catch (error) {
      if (run.abort.signal.aborted) {
        return
      }
      if (budget.timedOut()) {
        this.tooSlow.set(lockKey, true)
      } else if (!(error instanceof CheckpointDiskSpaceError)) {
        this.passes.set(passesKey(run), { ...passes, left: passes.left - 1 })
      }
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
}
