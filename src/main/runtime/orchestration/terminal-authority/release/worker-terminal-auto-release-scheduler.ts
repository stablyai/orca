import type { WorkerTerminalReleaseRuntime } from './worker-terminal-release-runtime'
import type { WorkerTerminalResourceRow } from './worker-terminal-ownership'
import { findWorkerTerminalClaim } from '../../db/worker-dispatch/worker-terminal-claim'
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

/** One timer for the nearest settled-worker deadline, local or one the home keeps for an older host. */
export class WorkerTerminalAutoReleaseScheduler {
  private timer: ReturnType<typeof setTimeout> | undefined
  private timerDeadlineMs: number | undefined
  /** Terminals whose countdown waits on a start, by that start's Dispatch. */
  private readonly awaitedByStart = new Map<string, WorkerTerminalResourceRow>()

  constructor(private readonly runtime: WorkerTerminalReleaseRuntime) {}

  rearm(): void {
    const next = this.runtime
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
      const claimed = this.runtime
        .getOrchestrationDb()
        .terminalAutoRelease.claimDueWorkerTerminalAutoReleases(
          Date.now(),
          (resource) =>
            this.runtime.isWorkerAgentInTurn(resource) || this.isAwaitedByStart(resource)
        )
      if (claimed > 0) {
        await reconcileRequestedWorkerTerminalReleases(this.runtime)
      }
    } catch (error) {
      // Claimed rows stay requested, so release recovery retries them after the next inventory.
      warnAutoReleaseFailure(error)
    }
    try {
      const federated = this.runtime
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

  /** A start that ended without taking the terminal leaves its earlier worker a full countdown. */
  dispatchChanged(dispatchId: string | null): void {
    if (!dispatchId || !this.awaitedByStart.has(dispatchId)) {
      return
    }
    // The notice comes from inside the write, so read and restart after it.
    queueMicrotask(() => {
      try {
        const db = this.runtime.getExistingOrchestrationDb()
        const resource = this.awaitedByStart.get(dispatchId)
        if (
          !db ||
          !resource?.pane_key ||
          db.workerDispatches.getWorkerDispatch(dispatchId)?.state === 'starting'
        ) {
          return
        }
        this.awaitedByStart.delete(dispatchId)
        if (!this.runtime.isWorkerAgentInTurn(resource)) {
          db.terminalAutoRelease.restartWorkerTerminalAutoRelease(resource.pane_key)
        }
      } catch (error) {
        warnAutoReleaseFailure(error)
      }
    })
  }

  /** Whether a start still waits to use this terminal, as behind a draft a close would lose. */
  private isAwaitedByStart(resource: WorkerTerminalResourceRow): boolean {
    const { pane_key: paneKey, terminal_handle: recorded } = resource
    if (!paneKey) {
      return false
    }
    const db = this.runtime.getOrchestrationDb()
    // An Orca restart remints handles, so the start may name the terminal by its current one.
    const current = this.runtime.getTerminalHandleForPaneKey(paneKey)
    for (const handle of new Set([recorded, current ?? recorded])) {
      const claim = findWorkerTerminalClaim(db, handle, this.runtime, paneKey)
      if (claim && db.workerDispatches.getWorkerDispatch(claim.dispatchId)?.state === 'starting') {
        this.awaitedByStart.set(claim.dispatchId, resource)
        return true
      }
    }
    return false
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
