import type { AutomationRun } from '../../../shared/automations/history/automation-run'

/** Runs an update returned unchanged because the final-status rule ignored its result. */
const ignoredRunResults = new WeakSet<AutomationRun>()

/** Run objects mutated in memory whose durable profile flush has not yet succeeded. */
const unflushedRunResults = new WeakSet<AutomationRun>()

export type AutomationRunFinishedMeta = { finishedAt: number; scheduledFor: number }

/** Final run transitions awaiting durable flush before notifying listeners. */
const finishedRunResults = new WeakMap<AutomationRun, AutomationRunFinishedMeta>()

export function markAutomationRunResultIgnored(run: AutomationRun): AutomationRun {
  ignoredRunResults.add(run)
  return run
}

/** Whether an update returned this run without changing anything, so there is nothing to save. */
export function automationRunResultIgnored(run: AutomationRun): boolean {
  return ignoredRunResults.has(run)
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

export function markAutomationRunFinished(
  run: AutomationRun,
  finishedAt: number,
  scheduledFor = run.scheduledFor
): void {
  finishedRunResults.set(run, { finishedAt, scheduledFor })
}

export function hasAutomationRunFinished(run: AutomationRun): boolean {
  return finishedRunResults.has(run)
}

export function carryAutomationRunFinished(from: AutomationRun, to: AutomationRun): void {
  const finished = finishedRunResults.get(from)
  if (finished) {
    finishedRunResults.delete(from)
    finishedRunResults.set(to, finished)
  }
}

export function takeAutomationRunFinished(run: AutomationRun): AutomationRunFinishedMeta | null {
  const finished = finishedRunResults.get(run) ?? null
  finishedRunResults.delete(run)
  return finished
}
