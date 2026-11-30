import type { AutomationRun } from '../../../shared/automations/history/automation-run'

/** Runs an update returned unchanged because the final-status rule ignored its result. */
const ignoredRunResults = new WeakSet<AutomationRun>()

export function markAutomationRunResultIgnored(run: AutomationRun): AutomationRun {
  ignoredRunResults.add(run)
  return run
}

/** Whether an update returned this run without changing anything, so there is nothing to save. */
export function automationRunResultIgnored(run: AutomationRun): boolean {
  return ignoredRunResults.has(run)
}
