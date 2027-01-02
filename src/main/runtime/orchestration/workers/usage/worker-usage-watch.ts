import type { OrchestrationDb } from '../../db/orchestration-db'
import type { AgentUsageClients } from '../../../../usage/agent-window/agent-window-usage'
import { SETTLE_DELAY_MS } from './worker-dispatch-usage-summary'
import {
  nextWorkerUsageRetryIn,
  recordSettledWorkerUsage,
  type FederatedWorkerUsageRead
} from './worker-usage-recorder'
import { isHostShuttingDown } from '../../../../host/host-shutdown-state'

/** A written Dispatch may just have settled: read it once its usage logs have its last turn. */
const FIRST_PASS_DELAY_MS = SETTLE_DELAY_MS + 5_000
/** A pass that left Dispatches waiting (settling, another page, a failed read cooling down, usage
 *  stores not started yet) runs again, a bounded number of times until the next Dispatch write. */
const RECHECK_DELAY_MS = 60_000
const MAX_RECHECKS = 15
const RETRY_MARGIN_MS = 1_000

/** Records each settled worker Dispatch's usage on its own, so it does not wait for someone to open
 *  the prompt cache report: some providers keep a response's usage only while Orca runs. Returns one
 *  pass, for a caller that can't wait for the next. */
export function watchSettledWorkerUsage(
  db: OrchestrationDb,
  clients: () => AgentUsageClients | null,
  readFederated: FederatedWorkerUsageRead | null = null
): () => Promise<boolean> {
  const pass = (): Promise<boolean> =>
    recordSettledWorkerUsage(db, clients(), Date.now(), readFederated)
  let timer: ReturnType<typeof setTimeout> | null = null
  let rechecks = 0
  let stopped = false
  const stop = (): void => {
    stopped = true
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
  }
  const arm = (delayMs: number): void => {
    if (timer || stopped) {
      return
    }
    timer = setTimeout(() => {
      timer = null
      if (isHostShuttingDown()) {
        stop()
        return
      }
      void pass()
        .catch((error: unknown) => {
          console.warn('[orchestration] recording worker usage failed', error)
          return true
        })
        .then((more) => {
          if (more && rechecks < MAX_RECHECKS) {
            rechecks += 1
            arm(RECHECK_DELAY_MS)
            return
          }
          // Past the frequent rechecks, a failed read is still retried once its cool-down ends.
          const retryIn = nextWorkerUsageRetryIn()
          if (retryIn !== null) {
            arm(retryIn + RETRY_MARGIN_MS)
          }
        })
    }, delayMs)
    timer.unref?.()
  }
  const notice = db.workerStatusListener
  db.workerStatusListener = (dispatchId, change, workerSessionId) => {
    notice?.(dispatchId, change, workerSessionId)
    if (change === 'written') {
      rechecks = 0
      arm(FIRST_PASS_DELAY_MS)
    }
  }
  db.onClose(stop)
  // Dispatches that settled while Orca was not running.
  arm(FIRST_PASS_DELAY_MS)
  return pass
}
