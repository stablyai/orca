import type { WorkerTerminalReleaseRuntime } from './worker-terminal-release-runtime'
import { reconcileRequestedWorkerTerminalReleases } from './worker-terminal-release-reconciliation'
import { releaseFederatedWorkerAtHomeDeadline } from '../../legacy-remote-home/federated-worker-home-auto-release'

import { localWorkerPolicyEnabled } from '../../local-worker-policy'
import {
  eligibleLocalWorkerReport,
  publishedLocalWorkerCheckout,
  releaseProofKey
} from './local-worker-release-policy'

const MAX_TIMER_DELAY_MS = 2_147_483_647
const POLICY_BATCH_SIZE = 4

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
  private checking = false
  private timer: ReturnType<typeof setTimeout> | undefined
  private timerDeadlineMs: number | undefined

  constructor(private readonly runtime: WorkerTerminalReleaseRuntime) {}

  rearm(): void {
    if (this.checking) {
      return
    }
    const next = this.runtime.getOrchestrationDb().nextWorkerTerminalAutoReleaseAtMs()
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
    if (this.checking) {
      return
    }
    this.checking = true
    try {
      const db = this.runtime.getOrchestrationDb()
      const now = Date.now()
      const guarded = localWorkerPolicyEnabled()
      const proofs = new Set<string>()
      if (guarded) {
        for (const resource of db.listDueWorkerTerminalAutoReleases(now, POLICY_BATCH_SIZE)) {
          if (
            !this.runtime.isWorkerAgentInTurn(resource) &&
            eligibleLocalWorkerReport(this.runtime, db, resource) &&
            (await publishedLocalWorkerCheckout(this.runtime, resource))
          ) {
            proofs.add(releaseProofKey(resource))
          }
        }
      }
      const claimed = db.claimDueWorkerTerminalAutoReleases(
        now,
        (resource) => this.runtime.isWorkerAgentInTurn(resource),
        guarded
          ? (resource) =>
              proofs.has(releaseProofKey(resource)) &&
              eligibleLocalWorkerReport(this.runtime, db, resource)
          : undefined,
        guarded ? POLICY_BATCH_SIZE : undefined
      )
      if (claimed > 0) {
        await reconcileRequestedWorkerTerminalReleases(this.runtime)
      }
    } catch (error) {
      // Claimed rows stay requested, so release recovery retries them after the next inventory.
      warnAutoReleaseFailure(error)
    }
    try {
      const db = this.runtime.getOrchestrationDb()
      const federated = db.claimDueFederatedHomeAutoReleases(Date.now())
      if (localWorkerPolicyEnabled()) {
        for (const dispatchId of federated) {
          db.endFederatedHomeAutoRelease(dispatchId)
        }
      } else {
        await Promise.all(
          federated.map((dispatchId) =>
            releaseFederatedWorkerAtHomeDeadline(this.runtime, dispatchId).catch(
              warnAutoReleaseFailure
            )
          )
        )
      }
    } catch (error) {
      warnAutoReleaseFailure(error)
    }
    this.checking = false
    try {
      this.rearm()
    } catch (error) {
      warnAutoReleaseFailure(error)
    }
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
    error: error instanceof Error ? error.message : String(error)
  })
}
