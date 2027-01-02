import {
  isFinalAutomationRunStatus,
  type AutomationRun
} from '#shared/automations/history/automation-run'
import type { PersistedState } from '#shared/orca-profiles/persisted-state-types'
import {
  runHasEvent,
  withFoldedEvent,
  type AutomationRunEvent
} from '#shared/automation-event-triggers'
import type { StoredAutomationRun } from '../../automations/run-history/automation-run-bot'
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

/** Count a repeat event on a thread, PR or issue into its unfinished run instead of starting another. */
export function foldAutomationEvent(
  operations: AutomationRunOperations,
  runId: string,
  event: AutomationRunEvent
): AutomationRun | null {
  const active = (operations.state.automationRuns ?? []).find(
    (run) => run.id === runId && !isFinalAutomationRunStatus(run.status)
  )
  return active ? foldOccurrence(operations, active, event.occurredAt, event) : null
}

// A repeat is the same occurrence, or for events the same source event.
export function foldOccurrence(
  operations: AutomationRunOperations,
  run: StoredAutomationRun,
  occurredAt: number,
  event: AutomationRunEvent | undefined,
  skipBotId?: string | null
): AutomationRun | null {
  if (
    event
      ? runHasEvent(run, event.key)
      : run.scheduledFor === occurredAt || run.lastOccurrenceAt === occurredAt
  ) {
    return markAutomationRunResultIgnored(run)
  }
  // Existing slots stay idempotent after an upgrade or retarget. Only new skips need a known match.
  if (skipBotId !== undefined && run.botIdAtAdmission !== skipBotId) {
    return null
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
