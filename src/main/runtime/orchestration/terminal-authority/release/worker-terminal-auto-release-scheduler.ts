import type { WorkerTerminalReleaseRuntime } from './worker-terminal-release-runtime'
import type { WorkerTerminalResourceRow } from './worker-terminal-ownership'
import { isEquivalentPaneKey } from '../../db/pane-key-match'
import { reconcileRequestedWorkerTerminalReleases } from './worker-terminal-release-reconciliation'
import { releaseFederatedWorkerAtHomeDeadline } from '../../legacy-remote-home/federated-worker-home-auto-release'
import { errorMessage } from '../../../../../shared/errors/error-message'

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

export type WorkerTerminalAutoReleaseRearm = { sweepKeptLimit?: boolean }

/** One timer for the nearest settled-worker deadline, local or one the home keeps for an older host;
 *  a rearm asked to also closes kept-open finished workers past the kept-open limit. */
export class WorkerTerminalAutoReleaseScheduler {
  private timer: ReturnType<typeof setTimeout> | undefined
  private timerDeadlineMs: number | undefined
  private keptLimitSweepQueued = false
  /** Panes a start waits to use, by its Dispatch, with the worker whose close came due meanwhile. */
  private readonly startHolds = new Map<
    string,
    { paneKey: string; deferred?: WorkerTerminalResourceRow }
  >()

  constructor(private readonly runtime: WorkerTerminalReleaseRuntime) {}

  rearm(options?: WorkerTerminalAutoReleaseRearm): void {
    if (options?.sweepKeptLimit) {
      this.queueKeptLimitSweep()
    }
    const next = this.runtime.parts.orchestration
      .getOrchestrationDb()
      .terminalAutoRelease.nextWorkerTerminalAutoReleaseAtMs()
    if (this.timer && this.timerDeadlineMs === next) {
      return
    }
    this.clear()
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
      const claimed = this.runtime.parts.orchestration
        .getOrchestrationDb()
        .terminalAutoRelease.claimDueWorkerTerminalAutoReleases(
          Date.now(),
          (resource) =>
            this.runtime.parts.workers.isWorkerAgentInTurn(resource) ||
            this.isHeldForStart(resource)
        )
      if (claimed > 0) {
        await reconcileRequestedWorkerTerminalReleases(this.runtime)
      }
    } catch (error) {
      // Claimed rows stay requested, so release recovery retries them after the next inventory.
      warnAutoReleaseFailure(error)
    }
    try {
      const federated = this.runtime.parts.orchestration
        .getOrchestrationDb()
        .federatedAutoReleases.claimDueFederatedHomeAutoReleases(Date.now())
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

  // Deferred, so a settlement whose transaction rearmed has committed before the sweep reads it.
  private queueKeptLimitSweep(): void {
    if (this.keptLimitSweepQueued) {
      return
    }
    this.keptLimitSweepQueued = true
    setTimeout(() => {
      this.keptLimitSweepQueued = false
      void this.releaseOverKeptLimit()
    }, 0).unref?.()
  }

  private async releaseOverKeptLimit(): Promise<void> {
    try {
      const claimed = this.runtime.parts.orchestration
        .getExistingOrchestrationDb()
        ?.terminalAutoRelease.claimWorkerTerminalsOverKeptLimit(
          (resource) =>
            this.runtime.parts.workers.isWorkerAgentInTurn(resource) ||
            this.findStartHold(resource) !== undefined
        )
      if (claimed) {
        await reconcileRequestedWorkerTerminalReleases(this.runtime)
      }
    } catch (error) {
      warnAutoReleaseFailure(error)
    }
  }

  /** Keeps the pane's terminal open while this start waits to use it, as behind a draft a close would lose. */
  holdForStart(dispatchId: string, paneKey: string | null): void {
    if (paneKey) {
      this.startHolds.set(dispatchId, { paneKey })
    }
  }

  /** A start that ended without taking the terminal restarts its earlier worker's close, if that came due meanwhile. */
  dispatchChanged(dispatchId: string | null): void {
    if (!dispatchId || !this.startHolds.has(dispatchId)) {
      return
    }
    // The notice comes from inside the write, so read and restart after it.
    queueMicrotask(() => {
      try {
        const db = this.runtime.parts.orchestration.getExistingOrchestrationDb()
        if (!db || db.workerDispatches.getWorkerDispatch(dispatchId)?.state === 'starting') {
          return
        }
        const hold = this.startHolds.get(dispatchId)
        this.startHolds.delete(dispatchId)
        if (hold?.deferred && !this.runtime.parts.workers.isWorkerAgentInTurn(hold.deferred)) {
          db.terminalAutoRelease.restartWorkerTerminalAutoRelease(hold.paneKey)
        }
      } catch (error) {
        warnAutoReleaseFailure(error)
      }
    })
  }

  private isHeldForStart(resource: WorkerTerminalResourceRow): boolean {
    const hold = this.findStartHold(resource)
    if (hold) {
      hold.deferred = resource
    }
    return hold !== undefined
  }

  private findStartHold(
    resource: WorkerTerminalResourceRow
  ): { paneKey: string; deferred?: WorkerTerminalResourceRow } | undefined {
    for (const hold of this.startHolds.values()) {
      if (resource.pane_key !== null && isEquivalentPaneKey(hold.paneKey, resource.pane_key)) {
        return hold
      }
    }
    return undefined
  }

  clear(): void {
    if (this.timer) {
      clearTimeout(this.timer)
    }
    this.timer = undefined
    this.timerDeadlineMs = undefined
  }
}

function warnAutoReleaseFailure(error: unknown): void {
  console.warn('[orchestration] worker terminal auto-release failed', {
    error: errorMessage(error)
  })
}
