import type { WorkspaceCleanupRunTrigger } from '../../../shared/workspace-cleanup/workspace-cleanup-run'
import { awakeNow } from '../../power/awake-clock'
import { WORKSPACE_CLEANUP_PASS_READ_BUDGET } from '../../ipc/workspace-cleanup/workspace-cleanup-git-evidence-budget'
import { readWorkspaceCleanupRunHistory } from './workspace-cleanup-run-history'

// Let the window restore its terminals and session drafts before the first evidence read.
export const STARTUP_DELAY_MS = 2 * 60 * 1000
export const HOURLY_MS = 60 * 60 * 1000
// One settings write per toggle; coalesce a burst of them into one run.
export const SETTINGS_DEBOUNCE_MS = 10 * 1000
const MAX_SCHEDULED_DELAY_MS = 12 * HOURLY_MS
// Idling only as long as a run took let a profile with thousands of workspaces scan half of every day.
const IDLE_PER_RUN_RATIO = 5
// A budgeted run that left workspaces unread resumes sooner than hourly, still one budget per window.
export const BACKLOG_DELAY_MS = 20 * 60 * 1000
const MIN_ADAPTIVE_READ_BUDGET = 20
const SLOW_PASS_THRESHOLD_MS = 30_000
const FAST_PASS_THRESHOLD_MS = 15_000
const MAX_FAILURE_BACKOFF_EXPONENT = 3

/** Idle several times as long as the last run took (1 h to 12 h), so a slow profile scans a small share of the day.
 *  `backlog`: the run's read budget ran out, so the floor drops to twenty minutes until every workspace is read.
 *  `consecutiveFailures`: repeated failed runs back off exponentially instead of retrying on the backlog cadence. */
export function scheduledDelayAfterRun(
  ranMs: number,
  backlog = false,
  consecutiveFailures = 0
): number {
  if (consecutiveFailures > 0) {
    const failureFloorMs =
      HOURLY_MS * 2 ** Math.min(consecutiveFailures - 1, MAX_FAILURE_BACKOFF_EXPONENT)
    return Math.min(MAX_SCHEDULED_DELAY_MS, Math.max(failureFloorMs, ranMs * IDLE_PER_RUN_RATIO))
  }
  // A tick that ran nothing left nothing unread, whatever an earlier run reported.
  const floorMs = backlog && ranMs > 0 ? BACKLOG_DELAY_MS : HOURLY_MS
  return Math.min(MAX_SCHEDULED_DELAY_MS, Math.max(floorMs, ranMs * IDLE_PER_RUN_RATIO))
}

/** Shrinks the per-pass read budget after slow or failed runs and recovers it after fast ones. */
export function nextAdaptiveReadBudget(
  currentBudget: number,
  ranMs: number,
  hadError: boolean
): number {
  if (hadError || ranMs >= SLOW_PASS_THRESHOLD_MS) {
    return Math.max(MIN_ADAPTIVE_READ_BUDGET, Math.floor(currentBudget / 2))
  }
  if (ranMs < FAST_PASS_THRESHOLD_MS) {
    return Math.min(WORKSPACE_CLEANUP_PASS_READ_BUDGET, currentBudget * 2)
  }
  return currentBudget
}

/** Tracks adaptive read budget and failure backoff across scheduled cleanup passes. */
export class ScheduledCleanupPacer {
  private consecutiveFailures = 0
  private readBudget = WORKSPACE_CLEANUP_PASS_READ_BUDGET

  passOptions(
    trigger: WorkspaceCleanupRunTrigger,
    now: number
  ): { reuse: boolean; now: number; readBudget?: number } {
    return evidencePassOptions(trigger, now, this.readBudget)
  }

  async measureRun(run: () => Promise<{ error?: string }>): Promise<number> {
    let hadError = false
    const ranMs = await awakeMsOf(async () => {
      try {
        hadError = (await run()).error !== undefined
      } catch (error) {
        hadError = true
        throw error
      }
    }).catch((error) => {
      this.recordRun(0, true)
      throw error
    })
    this.recordRun(ranMs, hadError)
    return ranMs
  }

  private recordRun(ranMs: number, hadError: boolean): void {
    this.consecutiveFailures = hadError ? this.consecutiveFailures + 1 : 0
    this.readBudget = nextAdaptiveReadBudget(this.readBudget, ranMs, hadError)
  }

  nextDelayMs(ranMs: number, backlog: boolean): number {
    return scheduledDelayAfterRun(ranMs, backlog, this.consecutiveFailures)
  }

  snapshot(): number {
    return this.readBudget
  }

  /** Clamped: a saved zero would double to zero forever. */
  restore(readBudget: unknown): void {
    if (typeof readBudget === 'number' && Number.isInteger(readBudget)) {
      this.readBudget = Math.min(
        WORKSPACE_CLEANUP_PASS_READ_BUDGET,
        Math.max(MIN_ADAPTIVE_READ_BUDGET, readBudget)
      )
    }
  }
}

/** How long a launch waits for its first run: a run that finished before the restart still earns its
 *  idle time, so restarting often does not re-read every workspace each time. */
function startupDelayAfterLastRun(
  lastRun: { startedAt: number; finishedAt: number } | undefined,
  now: number
): number {
  if (!lastRun) {
    return STARTUP_DELAY_MS
  }
  const ranMs = lastRun.finishedAt - lastRun.startedAt
  const sinceMs = now - lastRun.finishedAt
  // A clock set back would otherwise hold the first run off for as long as it was moved.
  if (!Number.isFinite(ranMs) || !Number.isFinite(sinceMs) || ranMs < 0 || sinceMs < 0) {
    return STARTUP_DELAY_MS
  }
  return Math.max(STARTUP_DELAY_MS, scheduledDelayAfterRun(ranMs) - sinceMs)
}

/** Calls `reschedule` with a later startup delay when the last completed run's idle time outlasts the
 *  usual one. A run that ended in an error (cancelled at quit) read only part of the fleet and earns none. */
export async function deferStartupRun(
  historyDirectory: string,
  savedLastRun: Promise<{ startedAt: number; finishedAt: number } | null>,
  reschedule: (delayMs: number) => void
): Promise<void> {
  try {
    // History skips uneventful runs, so it only fills in until the first progress save.
    const lastRun =
      (await savedLastRun) ??
      (await readWorkspaceCleanupRunHistory(historyDirectory)).find(
        (run) => run.error === undefined
      )
    const delayMs = startupDelayAfterLastRun(lastRun, Date.now())
    if (delayMs > STARTUP_DELAY_MS) {
      reschedule(delayMs)
    }
  } catch (error) {
    console.error('[workspace-cleanup] Could not read the last run before startup', error)
  }
}

// User-asked runs read everything fresh; unattended runs (including settings/repo changes) reuse unchanged kept rows within a budget.
export function reusesEvidence(trigger: WorkspaceCleanupRunTrigger): boolean {
  return trigger === 'hourly' || trigger === 'startup' || trigger === 'settings'
}

export function evidencePassOptions(
  trigger: WorkspaceCleanupRunTrigger,
  now: number,
  readBudget = WORKSPACE_CLEANUP_PASS_READ_BUDGET
): { reuse: boolean; now: number; readBudget?: number } {
  return reusesEvidence(trigger) ? { reuse: true, now, readBudget } : { reuse: false, now }
}

/** Awake milliseconds `run` took; time asleep mid-run must not stretch the backoff. */
export async function awakeMsOf(run: () => Promise<unknown>): Promise<number> {
  const startedAt = awakeNow()
  await run()
  return Math.max(0, awakeNow() - startedAt)
}

/** With only chat history on, hourly ticks before its sweep is due run nothing, so report the one that does. */
export function reportedWorkspaceCleanupNextRunAt(args: {
  nextRunAt: number | null
  nextTrigger: WorkspaceCleanupRunTrigger | null
  rulesOn: boolean
  chatHistoryOn: boolean
  chatHistoryDueAt: () => number
}): number | null {
  const next = args.nextRunAt
  if (next === null || (!args.rulesOn && !args.chatHistoryOn)) {
    return null
  }
  if (args.rulesOn || args.nextTrigger !== 'hourly') {
    return next
  }
  // Rule-less ticks finish at once, so each later tick is an hour on.
  const due = args.chatHistoryDueAt()
  return due <= next ? next : next + Math.ceil((due - next) / HOURLY_MS) * HOURLY_MS
}

export async function readWorkspaceCleanupStartupDelay(
  historyDirectory: string,
  savedLastRun: Parameters<typeof deferStartupRun>[1] = Promise.resolve(null)
): Promise<number> {
  let delay = STARTUP_DELAY_MS
  await deferStartupRun(historyDirectory, savedLastRun, (next) => {
    delay = next
  })
  return delay
}
