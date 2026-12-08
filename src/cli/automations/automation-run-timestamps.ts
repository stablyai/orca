import type { AutomationRun } from '../../shared/automations/history/automation-run'

export function formatAutomationRunTimestamps(run: AutomationRun): string[] {
  if (run.launchedAt != null) {
    return [`launchedAt: ${new Date(run.launchedAt).toISOString()}`]
  }
  // Only show the older dispatch timestamp when the run's status confirms handoff.
  if (run.dispatchedAt != null && (run.status === 'dispatched' || run.status === 'completed')) {
    return [`dispatchedAt: ${new Date(run.dispatchedAt).toISOString()}`]
  }
  // The host records in-turn handling when it completes, without dispatching a new run.
  if (run.handledInTurn && run.status === 'completed' && run.startedAt != null) {
    return [`handledInTurnRecordedAt: ${new Date(run.startedAt).toISOString()}`]
  }
  return []
}
