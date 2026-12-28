import type { Automation } from '#shared/automations/automation-definition'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import { automationRunFailure } from '#shared/automations/history/automation-run-failure-copy'
import { nextAutomationOccurrenceAfter } from '#shared/automations/scheduling/automation-schedule-occurrences'
import type { AutomationStorageAuthority } from './automation-owner-projection'
import { replaceAutomationRunById } from '../loading-store/automation-state/automation-runs-change-tracker'
import { createAutomationRun, type AutomationRunOperations } from './automation-run-operations'
import {
  automationScheduleZone,
  getLatestAutomationOccurrence
} from './automation-schedule-operations'

/** Keeps a per-minute schedule cheap after weeks offline; a longer gap shows this count. */
const MAX_COUNTED_MISSED_OCCURRENCES = 1_000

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
  // The due pass lists automations up front, so one may be edited or removed before its turn.
  const live = state.automations.find((entry) => entry.id === automation.id)
  if (live?.nextRunAt !== automation.nextRunAt) {
    return null
  }
  // A crash between a run's row and the schedule's advance leaves its slot after nextRunAt.
  const recorded = (state.automationRuns ?? [])
    .filter((run) => run.automationId === automation.id && run.trigger === 'scheduled')
    .map((run) => ({ from: run.scheduledFor, to: run.lastOccurrenceAt ?? run.scheduledFor }))
    .filter(({ to }) => to >= automation.nextRunAt)
  const zone = automationScheduleZone(automation, authority)
  const next = (after: number) =>
    nextAutomationOccurrenceAfter(automation.rrule, automation.dtstart, after, zone)
  let first: number | null = null
  let last = 0
  let count = 0
  let slot = next(automation.nextRunAt - 1)
  while (slot < before && count < MAX_COUNTED_MISSED_OCCURRENCES) {
    const row = recorded.find(({ from, to }) => from <= slot && slot <= to)
    if (!row) {
      first ??= slot
      last = slot
      count += 1
    }
    slot = next(row?.to ?? slot)
  }
  if (first === null) {
    return null
  }
  if (slot < before) {
    last = getLatestAutomationOccurrence(automation, authority, before - 1) ?? last
  }
  const created = createAutomationRun({ ...operations, flush: () => {} }, automation, first)
  const missed: AutomationRun = {
    ...created,
    status: 'skipped_missed',
    ...automationRunFailure('newerOccurrenceDue'),
    ...(count > 1 ? { occurrenceCount: count, lastOccurrenceAt: last } : {})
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
