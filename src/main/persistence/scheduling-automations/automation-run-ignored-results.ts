import type { AutomationRun } from '../../../shared/automations/history/automation-run'

/** Runs an update returned unchanged because the final-status rule ignored its result. */
const ignoredRunResults = new WeakSet<AutomationRun>()

/** Run objects mutated in memory whose durable profile flush has not yet succeeded. */
const unflushedRunResults = new WeakSet<AutomationRun>()

export function markAutomationRunResultIgnored(run: AutomationRun): AutomationRun {
  ignoredRunResults.add(run)
  return run
}

/** Whether an update returned this run without changing anything, so there is nothing to save. */
export function automationRunResultIgnored(run: AutomationRun): boolean {
  return ignoredRunResults.has(run)
}

export function clearAutomationRunResultIgnored(run: AutomationRun): void {
  ignoredRunResults.delete(run)
}

export function markAutomationRunUnflushed(run: AutomationRun): void {
  unflushedRunResults.add(run)
}

export function isAutomationRunUnflushed(run: AutomationRun): boolean {
  return unflushedRunResults.has(run)
}

export function clearAutomationRunUnflushed(run: AutomationRun): boolean {
  return unflushedRunResults.delete(run)
}
