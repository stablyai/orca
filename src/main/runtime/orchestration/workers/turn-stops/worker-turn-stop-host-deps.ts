import { startUnrefTimeout } from '#shared/timers/unref-timeout'
import { getStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { backgroundWaitReportDeps } from './worker-background-wait-rows'
import {
  ChatWorkerUsageLimitStalls,
  type UsageLimitStallTimers
} from './chat-worker-usage-limit-stall'
import type { WorkerTurnStopReportDeps } from './worker-turn-stop-report'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { workerAgentFallbackHandOff } from './worker-agent-fallback-handoff'

/** The report deps this host adds: background waits read from its status rows, its timers for
 *  held workers' usage-limit stalls, and moving a worker on to its fallback agents. */
export function hostWorkerTurnStopDeps(
  deps: () => WorkerTurnStopReportDeps,
  /** The runtime these deps report for; only ever an OrcaRuntimeService. */
  runtime: object
): Pick<
  WorkerTurnStopReportDeps,
  | 'chatWaitsOnBackground'
  | 'chatRunsInTurnBackgroundCommand'
  | 'chatSleepingUntil'
  | 'backgroundStopRequestedSince'
  | 'usageLimitStall'
  | 'agentFallback'
> {
  const background = backgroundWaitReportDeps()
  const helperCommand = (id: string) =>
    getStructuredAgentSessionHost()?.reads.helperBackgroundCommand(id)
  return {
    ...background,
    chatRunsInTurnBackgroundCommand: (id) =>
      background.chatRunsInTurnBackgroundCommand?.(id) === true ||
      helperCommand(id)?.running === true,
    chatSleepingUntil: (id) => {
      const sleep = getStructuredAgentSessionHost()?.reads.sleepingUntil(id)
      const commandEnd =
        background.chatRunsInTurnBackgroundCommand?.(id) === true
          ? undefined
          : helperCommand(id)?.endedAt
      return sleep === undefined
        ? commandEnd
        : commandEnd === undefined
          ? sleep
          : Math.max(sleep, commandEnd)
    },
    usageLimitStall: usageLimitStallTimers(deps),
    agentFallback: (...args) =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the runtime's abstract bases are only ever instantiated as OrcaRuntimeService, their sole concrete subclass.
      workerAgentFallbackHandOff(runtime as OrcaRuntimeService)(...args)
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
