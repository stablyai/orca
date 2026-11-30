import { backgroundWaitReportDeps } from './worker-background-wait-rows'
import { usageLimitStallTimers } from './chat-worker-usage-limit-stall'
import type { WorkerTurnStopReportDeps } from './worker-turn-stop-report'

/** The report deps this host adds: background waits read from its status rows, and its timers for
 *  held workers' usage-limit stalls. */
export function hostWorkerTurnStopDeps(
  deps: () => WorkerTurnStopReportDeps
): Pick<
  WorkerTurnStopReportDeps,
  'chatWaitsOnBackground' | 'backgroundStopRequestedSince' | 'usageLimitStall'
> {
  return { ...backgroundWaitReportDeps(), usageLimitStall: usageLimitStallTimers(deps) }
}
