import { backgroundWaitReportDeps } from './worker-background-wait-rows'
import {
  ChatWorkerUsageLimitStalls,
  type UsageLimitStallTimers
} from './chat-worker-usage-limit-stall'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { WorkerTurnFailureRetries } from './worker-turn-failure-retries'

export type WorkerTurnStopReportDeps = {
  getDb: () => OrchestrationDb | null
  /** `check --wait` holds a `dispatch:<id>` waiter: a deliberate wait. */
  isWaitingForMail: (mailbox: string) => boolean
  notify: (handle: string, messageType: string) => void
  /** Whether a mailbox reaches a chat coordinator, whose user sees the approval card; unknown reads as no. */
  isChatMailbox?: (mailbox: string) => boolean
  /** Whether the user lets coordinator agents allow this machine's workers' prompts; unknown reads as no. */
  coordinatorApprovals?: () => boolean
  /** A chat whose turn ended while its own background tasks run: its background waits own that rest. */
  chatWaitsOnBackground?: (sessionId: string) => boolean
  /** A person stopped this chat's background work at or after `since`. */
  backgroundStopRequestedSince?: (sessionId: string, since: number) => boolean
  /** Subscribe to live background-stop requests so pending fallback wakes settle durably at once. */
  onBackgroundStopRequested?: (listener: (sessionId: string) => void) => () => void
  /** Binds the runtime's pending-fallback check into `chatWaitsOnBackground`. */
  bindPendingFallback?: (hasPendingFallback: (paneKey: string) => boolean) => void
  /** A chat worker's usage limit Orca promised to continue: its coordinator hears again if it never does. */
  usageLimitStall?: UsageLimitStallTimers
  failureRetries?: WorkerTurnFailureRetries
}

/** The report deps this host adds: background waits read from its status rows, and its timers for
 *  held workers' usage-limit stalls. */
export function hostWorkerTurnStopDeps(
  deps: () => WorkerTurnStopReportDeps
): Pick<
  WorkerTurnStopReportDeps,
  'chatWaitsOnBackground' | 'backgroundStopRequestedSince' | 'usageLimitStall' | 'failureRetries'
> {
  return {
    ...backgroundWaitReportDeps(),
    usageLimitStall: usageLimitStallTimers(deps),
    failureRetries: new WorkerTurnFailureRetries(() => deps().getDb())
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
