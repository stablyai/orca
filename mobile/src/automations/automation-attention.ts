import type { MobileAutomationRow } from './automation-reply-schema'
import { automationDueAt } from './automation-next-run-label'

// The desktop list's Needs attention: the last run failed or couldn't start without help.
const FAILED_RUN_STATUSES: ReadonlySet<string> = new Set([
  'dispatch_failed',
  'skipped_needs_interactive_auth',
  'skipped_unavailable'
])

/** A run that failed or couldn't start without help, shown in the failure colour everywhere. */
export function automationRunFailed(status: string | null | undefined): boolean {
  return status != null && FAILED_RUN_STATUSES.has(status)
}

export function automationLastRunFailed(row: MobileAutomationRow): boolean {
  return automationRunFailed(row.item.usageSummary?.lastRunStatus)
}

/** A one-time wait whose run fired (the host's word, which includes a run that failed for good),
 *  or completed after its time. A manual run before then, or a missed one, leaves it armed. */
export function automationWaitSpent(row: MobileAutomationRow, now: number): boolean {
  if (row.automation.once === undefined) {
    return false
  }
  const due = automationDueAt(row.automation)
  return (
    row.fired === true ||
    (row.item.usageSummary?.lastRunStatus === 'completed' && !(due !== undefined && due > now))
  )
}
