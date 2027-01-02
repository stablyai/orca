import { isHostShuttingDown } from '../../../../host/host-shutdown-state'
import { federationRelayRetryDelayMs } from '../../federation/relay/federation-relay-scheduler'

const MAIL_POINTER_REPOINT_DELAY_MS = 2_000
const WORKER_REPORT_RETRY_BASE_MS = 60_000
const WORKER_REPORT_RETRY_MAX_MS = 60 * WORKER_REPORT_RETRY_BASE_MS

export type EscalationRetryConditions = {
  release?: () => void
}

export class MailPointerRepointScheduler {
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly refusals = new Map<string, EscalationRetryConditions>()

  constructor(
    private readonly repoint: (handle: string) => void,
    private readonly repointRestored = repoint
  ) {}

  schedule(handle: string): void {
    if (this.timers.has(handle)) {
      return
    }
    this.setTimer(handle, MAIL_POINTER_REPOINT_DELAY_MS, () => {
      this.timers.delete(handle)
      this.repoint(handle)
    })
  }

  /** Mail found when the database opened; its own timer, so a live repoint is never downgraded. */
  scheduleRestored(handle: string): void {
    const key = `restored:${handle}`
    if (this.timers.has(key)) {
      return
    }
    this.setTimer(key, MAIL_POINTER_REPOINT_DELAY_MS, () => {
      this.timers.delete(key)
      this.repointRestored(handle)
    })
  }

  retryEscalation(
    id: string,
    retry: (conditions?: EscalationRetryConditions) => Promise<boolean>,
    conditions?: EscalationRetryConditions,
    delayMs = federationRelayRetryDelayMs
  ): void {
    const key = `escalation:${id}`
    if (conditions) {
      this.refusals.set(id, conditions)
    }
    if (this.timers.has(key)) {
      return
    }
    const schedule = (failures: number) => {
      this.setTimer(key, delayMs(failures), (timer) => {
        void retry(this.refusals.get(id)).then(
          (again) => {
            if (this.timers.get(key) !== timer) {
              return
            }
            if (again) {
              schedule(failures + 1)
            } else {
              this.timers.delete(key)
              this.refusals.delete(id)
            }
          },
          (error: unknown) => {
            if (this.timers.get(key) === timer) {
              schedule(failures + 1)
            }
            if (failures === 0) {
              console.warn('[orchestration] retrying an escalation failed', id, error)
            }
          }
        )
      })
    }
    schedule(0)
  }

  retryGoneReport(dispatchId: string, retry: () => Promise<boolean>): void {
    this.retryWorkerReport(`gone-report:${dispatchId}`, retry)
  }

  /** Replaces an earlier retry for this worker; `null` only drops it. */
  retryRestReport(dispatchId: string, retry: (() => Promise<boolean>) | null): void {
    const id = `rest-report:${dispatchId}`
    this.cancelEscalation(id)
    if (retry) {
      this.retryWorkerReport(id, retry)
    }
  }

  private retryWorkerReport(id: string, retry: () => Promise<boolean>): void {
    if (isHostShuttingDown()) {
      return
    }
    this.retryEscalation(
      id,
      async () => (isHostShuttingDown() ? false : retry()),
      undefined,
      (failures) =>
        Math.min(WORKER_REPORT_RETRY_MAX_MS, WORKER_REPORT_RETRY_BASE_MS * 2 ** failures)
    )
  }

  cancelEscalation(id: string): void {
    this.refusals.delete(id)
    const key = `escalation:${id}`
    const timer = this.timers.get(key)
    if (timer) {
      clearTimeout(timer)
      this.timers.delete(key)
    }
  }

  private setTimer(
    key: string,
    delayMs: number,
    run: (timer: ReturnType<typeof setTimeout>) => void
  ): void {
    const timer = setTimeout(() => {
      if (this.timers.get(key) === timer) {
        run(timer)
      }
    }, delayMs)
    timer.unref?.()
    this.timers.set(key, timer)
  }

  /** Repoints and retries still pending; a quiet scheduler holds none. */
  get pendingCount(): number {
    return this.timers.size
  }

  clear(): void {
    for (const timer of this.timers.values()) {
      clearTimeout(timer)
    }
    this.timers.clear()
    this.refusals.clear()
  }
}
