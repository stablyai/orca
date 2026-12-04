import type { WorkspaceCleanupRunTrigger } from '../../../shared/workspace-cleanup/workspace-cleanup-run'
import { awakeNow } from '../../power/awake-clock'

// Let the window restore its terminals and session drafts before the first evidence read.
export const STARTUP_DELAY_MS = 2 * 60 * 1000
export const HOURLY_MS = 60 * 60 * 1000
// One settings write per toggle; coalesce a burst of them into one run.
export const SETTINGS_DEBOUNCE_MS = 10 * 1000
const MAX_SCHEDULED_DELAY_MS = 6 * HOURLY_MS

/** Idle at least as long as the last run took (1 h to 6 h), so a slow profile is not always scanning. */
export function scheduledDelayAfterRun(ranMs: number): number {
  return Math.min(MAX_SCHEDULED_DELAY_MS, Math.max(HOURLY_MS, ranMs))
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
