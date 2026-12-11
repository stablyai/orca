import type { MobileAutomationRow } from './automation-reply-schema'
import { automationDueAt } from './automation-next-run-label'

// The desktop list's Needs attention: the last run failed or couldn't start without help.
const FAILED_RUN_STATUSES: ReadonlySet<string> = new Set([
  'dispatch_failed',
  'skipped_needs_interactive_auth',
  'skipped_unavailable'
])

export function automationLastRunFailed(row: MobileAutomationRow): boolean {
  const status = row.item.usageSummary?.lastRunStatus
  return status != null && FAILED_RUN_STATUSES.has(status)
}

/** A one-time wait whose run fired, or completed after its time. A manual run before then, or a
 *  refused, missed or failed one, leaves the wait armed. */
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
