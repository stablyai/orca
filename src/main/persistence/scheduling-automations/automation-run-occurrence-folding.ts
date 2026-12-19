import {
  isFinalAutomationRunStatus,
  type AutomationRun
} from '../../../shared/automations/history/automation-run'
import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import {
  runHasEvent,
  withFoldedEvent,
  type AutomationRunEvent
} from '../../../shared/automation-event-triggers'
import { markAutomationRunResultIgnored } from './automation-run-ignored-results'
import type { AutomationRunOperations } from './automation-run-operations'

export function touchAutomation(state: PersistedState, automationId: string, now: number): boolean {
  if (!state.automations.some((entry) => entry.id === automationId)) {
    return false
  }
  state.automations = state.automations.map((entry) =>
    entry.id === automationId ? { ...entry, lastRunAt: now, updatedAt: now } : entry
  )
  return true
}

// A security alert has no thread; one advisory opens an alert per package, so a burst folds per repo.
function sharesFoldTarget(run: AutomationRun, event: AutomationRunEvent): boolean {
  if (event.subject !== undefined) {
    return run.event?.subject === event.subject
  }
  return (
    event.source === 'github' &&
    event.event === 'security_alert' &&
    event.place !== undefined &&
    run.event?.source === event.source &&
    run.event.event === event.event &&
    run.event.place === event.place
  )
}

/** Count a repeat event on a thread, PR, issue or alerted repo into its unfinished run instead of starting another. */
export function foldAutomationEvent(
  operations: AutomationRunOperations,
  automationId: string,
  event: AutomationRunEvent
): AutomationRun | null {
  const active = (operations.state.automationRuns ?? []).find(
    (run) =>
      run.automationId === automationId &&
      run.trigger === 'event' &&
      sharesFoldTarget(run, event) &&
      !isFinalAutomationRunStatus(run.status)
  )
  return active ? foldOccurrence(operations, active, event.occurredAt, event) : null
}

// A repeat is the same occurrence, or for events the same source event.
export function foldOccurrence(
  operations: AutomationRunOperations,
  run: AutomationRun,
  occurredAt: number,
  event: AutomationRunEvent | undefined
): AutomationRun {
  if (
    event ? runHasEvent(run, event.key) : (run.lastOccurrenceAt ?? run.scheduledFor) === occurredAt
  ) {
    return markAutomationRunResultIgnored(run)
  }
  const counted: AutomationRun = {
    ...run,
    occurrenceCount: (run.occurrenceCount ?? 1) + 1,
    // A late event is counted but never moves the latest occurrence back.
    lastOccurrenceAt: Math.max(run.lastOccurrenceAt ?? run.scheduledFor, occurredAt)
  }
  const updated = event ? withFoldedEvent(counted, event) : counted
  const previousRuns = operations.state.automationRuns
  let replacedCount = 0
  // Replace the array to invalidate identity-keyed list projections.
  const nextRuns = previousRuns.map((entry) =>
    entry.id === run.id ? ((replacedCount += 1), updated) : entry
  )
  operations.state.automationRuns = nextRuns
  operations.recordAutomationRunsDelta?.(
    replacedCount === 1 ? { updates: [updated] } : null,
    previousRuns,
    nextRuns
  )
  const touchedAutomations = touchAutomation(operations.state, run.automationId, Date.now())
  operations.flush({ touchedAutomations })
  return updated
}
