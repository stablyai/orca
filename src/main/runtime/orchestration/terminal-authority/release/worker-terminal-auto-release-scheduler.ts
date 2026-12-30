import type { WorkerTerminalReleaseRuntime } from './worker-terminal-release-runtime'
import { reconcileRequestedWorkerTerminalReleases } from './worker-terminal-release-reconciliation'
import { releaseFederatedWorkerAtHomeDeadline } from '../../legacy-remote-home/federated-worker-home-auto-release'

const MAX_TIMER_DELAY_MS = 2_147_483_647

const schedulerByRuntime = new WeakMap<
  WorkerTerminalReleaseRuntime,
  WorkerTerminalAutoReleaseScheduler
>()

// Keyed by runtime, not a field: the database can open while the runtime is still constructing.
export function getWorkerTerminalAutoReleaseScheduler(
  runtime: WorkerTerminalReleaseRuntime
): WorkerTerminalAutoReleaseScheduler {
  let scheduler = schedulerByRuntime.get(runtime)
  if (!scheduler) {
    scheduler = new WorkerTerminalAutoReleaseScheduler(runtime)
    schedulerByRuntime.set(runtime, scheduler)
  }
  return scheduler
}

/** One timer for the nearest settled-worker deadline, local or one the home keeps for an older host. */
export class WorkerTerminalAutoReleaseScheduler {
  private timer: ReturnType<typeof setTimeout> | undefined
  private timerDeadlineMs: number | undefined
  private pendingRetryAttempt = 0

  constructor(private readonly runtime: WorkerTerminalReleaseRuntime) {}

  rearm(): void {
    const db = this.runtime.getOrchestrationDb()
    db.armUnarmedFailedOrStoppedWorkerAutoReleases(Date.now(), false)
    const nextAutoRelease = db.nextWorkerTerminalAutoReleaseAtMs()
    const hasBacklog = db.listWorkerTerminalReleaseBacklog(1).length > 0
    const nextBacklogRetry = hasBacklog
      ? Date.now() +
        (this.pendingRetryAttempt === 0
          ? 0
          : Math.min(1_000 * 2 ** (this.pendingRetryAttempt - 1), 30_000))
      : null
    const next =
      nextAutoRelease !== null && nextBacklogRetry !== null
        ? Math.min(nextAutoRelease, nextBacklogRetry)
        : (nextAutoRelease ?? nextBacklogRetry)
    if (this.timer && this.timerDeadlineMs === next) {
      return
    }
    this.clearTimer()
    if (next === null) {
      return
    }
    const timer = setTimeout(
      () => {
        if (this.timer !== timer) {
          return
        }
        this.timer = undefined
        this.timerDeadlineMs = undefined
        void this.releaseDue()
      },
      Math.min(Math.max(0, next - Date.now()), MAX_TIMER_DELAY_MS)
    )
    timer.unref?.()
    this.timer = timer
    this.timerDeadlineMs = next
  }

  async releaseDue(): Promise<void> {
    try {
      const db = this.runtime.getOrchestrationDb()
      const nowMs = Date.now()
      db.armUnarmedFailedOrStoppedWorkerAutoReleases(nowMs, false)
      const claimed = db.claimDueWorkerTerminalAutoReleases(nowMs, (resource) =>
        this.runtime.isWorkerAgentInTurn(resource)
      )
      if (claimed > 0 || db.listWorkerTerminalReleaseBacklog(1).length > 0) {
        const result = await reconcileRequestedWorkerTerminalReleases(this.runtime)
        this.pendingRetryAttempt =
          result.pending > 0 ? Math.min(this.pendingRetryAttempt + 1, 5) : 0
      } else {
        this.pendingRetryAttempt = 0
      }
    } catch (error) {
      // Claimed rows stay requested, so release recovery retries them after the next inventory.
      warnAutoReleaseFailure(error)
    }
    try {
      const federated = this.runtime
        .getOrchestrationDb()
        .claimDueFederatedHomeAutoReleases(Date.now())
      await Promise.all(
        federated.map((dispatchId) =>
          releaseFederatedWorkerAtHomeDeadline(this.runtime, dispatchId).catch(
            warnAutoReleaseFailure
          )
        )
      )
    } catch (error) {
      warnAutoReleaseFailure(error)
    }
    try {
      this.rearm()
    } catch (error) {
      warnAutoReleaseFailure(error)
    }
  }

  clear(): void {
    this.clearTimer()
    this.pendingRetryAttempt = 0
  }

  private clearTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer)
    }
    this.timer = undefined
    this.timerDeadlineMs = undefined
  }
}

function warnAutoReleaseFailure(error: unknown): void {
  console.warn('[orchestration] worker terminal auto-release failed', {
    error: error instanceof Error ? error.message : String(error)
  })
}
