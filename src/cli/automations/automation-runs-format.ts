import {
  getAutomationRunListedAt,
  type AutomationRun
} from '../../shared/automations/history/automation-run'
import { terminalSafeLine } from '../../shared/terminal/output/terminal-safe-text'
import { quoteCliCommandArgument } from '../arguments/shell-command-quote'
import { formatAutomationRunWaiting } from './automation-run-waiting-format'

/** A column field on one line: a line break leaves the indent after it, which would shift the next column. */
export const columnField = (value: string): string =>
  terminalSafeLine(value).replaceAll(/\s+/g, ' ').trim()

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

export function formatAutomationRunPrecheck(run: AutomationRun): string {
  const result = run.precheckResult
  if (!result) {
    return 'none'
  }
  const outcome = result.timedOut
    ? 'timed out'
    : result.error
      ? 'error'
      : `exit ${result.exitCode ?? 'unknown'}`
  const output = result.stderr.trim() || result.stdout.trim()
  return output ? `${outcome}; ${output}` : outcome
}

export function formatAutomationRuns(result: { runs: readonly AutomationRun[] }): string {
  if (result.runs.length === 0) {
    return 'No automation runs found.'
  }
  return result.runs
    .map((run) =>
      [
        `${run.id}  ${run.automationId}  ${run.status}  ${run.trigger}  ${new Date(getAutomationRunListedAt(run)).toISOString()}`,
        columnField(run.title),
        ...(run.waiting ? [formatAutomationRunWaiting(run.status, run.waiting)] : []),
        ...formatAutomationRunTimestamps(run),
        ...(run.precheckResult ? [`precheck: ${formatAutomationRunPrecheck(run)}`] : []),
        ...(run.error ? [`error: ${run.error}`] : [])
      ].join('\n')
    )
    .join('\n\n')
}

export function formatAutomationRunsPage(
  result: { runs: readonly AutomationRun[]; nextCursor: string | null },
  active: { automationId?: string; limit?: number } = {}
): string {
  const runs = formatAutomationRuns(result)

  if (!result.nextCursor) {
    return runs
  }
  const flags = [
    ...(active.automationId ? [`--id ${quoteCliCommandArgument(active.automationId)}`] : []),
    ...(active.limit === undefined ? [] : [`--limit ${active.limit}`]),
    `--cursor ${result.nextCursor}`
  ]
  return `${runs}\n\nNext page: ${flags.join(' ')}`
}
