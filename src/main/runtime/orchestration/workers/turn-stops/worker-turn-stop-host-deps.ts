import { startUnrefTimeout } from '#shared/timers/unref-timeout'
import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { backgroundWaitReportDeps } from './worker-background-wait-rows'
import {
  ChatWorkerUsageLimitStalls,
  type UsageLimitStallTimers
} from './chat-worker-usage-limit-stall'
import type { WorkerTurnStopReportDeps } from './worker-turn-stop-report'

/** The report deps this host adds: background waits read from its status rows, and its timers for
 *  held workers' usage-limit stalls. */
export function hostWorkerTurnStopDeps(
  deps: () => WorkerTurnStopReportDeps
): Pick<
  WorkerTurnStopReportDeps,
  | 'chatWaitsOnBackground'
  | 'chatRunsInTurnBackgroundCommand'
  | 'chatSleepingUntil'
  | 'backgroundStopRequestedSince'
  | 'usageLimitStall'
> {
  return {
    ...backgroundWaitReportDeps(),
    chatSleepingUntil: (id) => getStructuredAgentSessionHost()?.reads.sleepingUntil(id),
    usageLimitStall: usageLimitStallTimers(deps)
  }
}

/** This process's stall timers; `deps` is read once, at the first arm. */
function usageLimitStallTimers(deps: () => WorkerTurnStopReportDeps): UsageLimitStallTimers {
  const startedAt = Date.now()
  let stalls: ChatWorkerUsageLimitStalls | undefined
  const get = () =>
    (stalls ??= new ChatWorkerUsageLimitStalls({
      ...deps(),
      setTimer: startUnrefTimeout,
      now: Date.now,
      startedAt
    }))
  return {
    arm: (dispatchId) => get().arm(dispatchId),
    reported: (dispatchId, facts) => {
      if (facts?.orcaContinues === true) {
        get().arm(dispatchId)
      }
    },
    release: (dispatchId) => stalls?.release(dispatchId),
    retire: (dispatchId) => stalls?.retire(dispatchId),
    rescanLater: () => get().rescanLater(),
    dispose: () => stalls?.dispose()
  }
}
