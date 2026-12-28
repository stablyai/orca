import type { Automation } from '../../../shared/automations/automation-definition'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import { nextAutomationOccurrenceAfter } from '../../../shared/automations/scheduling/automation-schedule-occurrences'
import type { AutomationStorageAuthority } from './automation-owner-projection'
import { replaceAutomationRunById } from '../loading-store/automation-state/automation-runs-change-tracker'
import { createAutomationRun, type AutomationRunOperations } from './automation-run-operations'
import {
  automationScheduleZone,
  getLatestAutomationOccurrence
} from './automation-schedule-operations'

/** Keeps a per-minute schedule cheap after weeks offline; a longer gap shows this count. */
export const MAX_COUNTED_MISSED_OCCURRENCES = 1_000

const SUPERSEDED_OCCURRENCE =
  'Orca skipped this occurrence because a newer scheduled occurrence was due.'

/** One missed row for the slots from the saved next run up to `before`, in the save that moves that next run there. */
export function recordMissedAutomationGap(
  operations: AutomationRunOperations,
  authority: AutomationStorageAuthority,
  automation: Automation,
  before: number
): AutomationRun | null {
  const { state } = operations
  if (automation.nextRunAt >= before) {
    return null
  }
  // A crash between a run's row and the schedule's advance leaves its slot behind nextRunAt.
  const recorded = (state.automationRuns ?? [])
    .filter((run) => run.automationId === automation.id && run.trigger === 'scheduled')
    .reduce(
      (latest, run) => Math.max(latest, run.lastOccurrenceAt ?? run.scheduledFor),
      automation.nextRunAt - 1
    )
  const zone = automationScheduleZone(automation, authority)
  const next = (after: number) =>
    nextAutomationOccurrenceAfter(automation.rrule, automation.dtstart, after, zone)
  const first = next(recorded)
  if (first >= before) {
    return null
  }
  let count = 1
  for (
    let slot = next(first);
    slot < before && count < MAX_COUNTED_MISSED_OCCURRENCES;
    slot = next(slot)
  ) {
    count += 1
  }
  const created = createAutomationRun({ ...operations, flush: () => {} }, automation, first)
  const missed: AutomationRun = {
    ...created,
    status: 'skipped_missed',
    error: SUPERSEDED_OCCURRENCE,
    ...(count > 1
      ? {
          occurrenceCount: count,
          lastOccurrenceAt:
            getLatestAutomationOccurrence(automation, authority, before - 1) ?? first
        }
      : {})
  }
  const previousRuns = state.automationRuns
  const { nextRuns, delta } = replaceAutomationRunById(previousRuns, created.id, missed)
  state.automationRuns = nextRuns
  operations.recordAutomationRunsDelta?.(delta, previousRuns, nextRuns)
  state.automations = state.automations.map((entry) =>
    entry.id === automation.id ? { ...entry, nextRunAt: before } : entry
  )
  operations.flush()
  return missed
}
