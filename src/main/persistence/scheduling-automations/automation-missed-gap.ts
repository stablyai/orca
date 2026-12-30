import type { Automation } from '#shared/automations/automation-definition'
import {
  MISSED_OCCURRENCE_COUNT_LIMIT,
  type AutomationRun
} from '#shared/automations/history/automation-run'
import { automationRunFailure } from '#shared/automations/history/automation-run-failure-copy'
import { nextAutomationOccurrenceAfter } from '#shared/automations/scheduling/automation-schedule-occurrences'
import type { AutomationStorageAuthority } from './automation-owner-projection'
import { replaceAutomationRunById } from '../loading-store/automation-state/automation-runs-change-tracker'
import { createAutomationRun, type AutomationRunOperations } from './automation-run-operations'
import {
  automationScheduleZone,
  getLatestAutomationOccurrence
} from './automation-schedule-operations'

/** One missed row for the slots from the saved next run up to `before`, in the save that moves that next run there. */
export function recordMissedAutomationGap(
  operations: AutomationRunOperations,
  authority: AutomationStorageAuthority,
  listed: Automation,
  before: number
): AutomationRun | null {
  const { state } = operations
  // The due pass lists automations up front, so one may be edited, paused or removed before its turn.
  const automation = state.automations.find((entry) => entry.id === listed.id)
  if (!automation?.enabled || automation.nextRunAt !== listed.nextRunAt) {
    return null
  }
  if (automation.nextRunAt >= before) {
    return null
  }
  // A folded row proves only its first and newest slots; the ones between may be missing.
  const recorded = new Set(
    (state.automationRuns ?? []).flatMap((run) =>
      run.automationId === automation.id && run.trigger === 'scheduled'
        ? [run.scheduledFor, run.lastOccurrenceAt ?? run.scheduledFor]
        : []
    )
  )
  const zone = automationScheduleZone(automation, authority)
  const next = (after: number) =>
    nextAutomationOccurrenceAfter(automation.rrule, automation.dtstart, after, zone)
  let first: number | null = null
  let last = 0
  let count = 0
  let slot = next(automation.nextRunAt - 1)
  while (slot < before && count < MISSED_OCCURRENCE_COUNT_LIMIT) {
    if (!recorded.has(slot)) {
      first ??= slot
      last = slot
      count += 1
    }
    slot = next(slot)
  }
  if (first === null) {
    return null
  }
  if (slot < before) {
    let end = getLatestAutomationOccurrence(automation, authority, before - 1)
    while (end !== null && recorded.has(end)) {
      end = getLatestAutomationOccurrence(automation, authority, end - 1)
    }
    last = end ?? last
  }
  const created = createAutomationRun({ ...operations, flush: () => {} }, automation, first)
  const missed: AutomationRun = {
    ...created,
    // The latest slot's row is often made in the same millisecond, and must list as newer.
    createdAt: created.createdAt - 1,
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
