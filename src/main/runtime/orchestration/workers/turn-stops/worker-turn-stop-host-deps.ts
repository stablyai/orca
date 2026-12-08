import { backgroundWaitReportDeps } from './worker-background-wait-rows'
import {
  ChatWorkerUsageLimitStalls,
  type UsageLimitStallTimers
} from './chat-worker-usage-limit-stall'
import { readLiveChatBackgroundTasks } from './chat-model-wait-journal'
import type { WorkerTurnStopReportDeps } from './worker-turn-stop-report'
import { createWorkerWakeabilityCheck } from './worker-wake-delivery'

/** The report deps this host adds: background waits read from its status rows, and its timers for
 *  held workers' usage-limit stalls. */
export function hostWorkerTurnStopDeps(
  deps: () => WorkerTurnStopReportDeps
): Pick<
  WorkerTurnStopReportDeps,
  | 'chatWaitsOnBackground'
  | 'backgroundStopRequestedSince'
  | 'onBackgroundStopRequested'
  | 'bindPendingFallback'
  | 'usageLimitStall'
  | 'checkWorkerWakeability'
  | 'readChatBackgroundTasks'
> {
  return {
    ...backgroundWaitReportDeps(),
    usageLimitStall: usageLimitStallTimers(deps),
    checkWorkerWakeability: createWorkerWakeabilityCheck(),
    readChatBackgroundTasks: readLiveChatBackgroundTasks
  }
}

function unrefTimer(run: () => unknown, delayMs: number): { cancel: () => void } {
  const timer = setTimeout(run, delayMs)
  timer.unref?.()
  return { cancel: () => clearTimeout(timer) }
}

/** This process's stall timers; `deps` is read once, at the first arm. */
export function usageLimitStallTimers(deps: () => WorkerTurnStopReportDeps): UsageLimitStallTimers {
  const startedAt = Date.now()
  let stalls: ChatWorkerUsageLimitStalls | undefined
  const get = () =>
    (stalls ??= new ChatWorkerUsageLimitStalls({
      ...deps(),
      setTimer: unrefTimer,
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
