import {
  getAutomationRunListedAt,
  type AutomationRun
} from '../../shared/automations/history/automation-run'
import { terminalSafeLine } from '../../shared/terminal/output/terminal-safe-text'
import { quoteCliCommandArgument } from '../arguments/shell-command-quote'
import { formatAutomationRunWaiting } from './automation-run-waiting-format'

function formatElapsed(ms: number): string {
  const totalSeconds = Math.round(ms / 1000)
  if (totalSeconds < 60) {
    return `${totalSeconds}s`
  }
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  if (minutes < 60) {
    return seconds === 0 ? `${minutes}m` : `${minutes}m ${seconds}s`
  }
  const hours = Math.floor(minutes / 60)
  const restMinutes = minutes % 60
  return restMinutes === 0 ? `${hours}h` : `${hours}h ${restMinutes}m`
}

function formatAutomationRunStartLag(run: AutomationRun): string | null {
  if (
    run.trigger !== 'scheduled' ||
    run.startedAt === null ||
    run.notStarted === true ||
    (run.status === 'dispatch_failed' &&
      run.precheckResult == null &&
      run.launchedAt === undefined) ||
    run.status === 'pending' ||
    run.status === 'skipped_missed' ||
    (run.status === 'skipped_unavailable' && run.precheckResult == null) ||
    run.status === 'skipped_needs_interactive_auth'
  ) {
    return null
  }
  const lagMs = run.startedAt - run.scheduledFor
  return lagMs < 0
    ? `started ${formatElapsed(-lagMs)} before scheduled time`
    : `${formatElapsed(lagMs)} after scheduled time`
}

/** A column field on one line: a line break leaves the indent after it, which would shift the next column. */
export const columnField = (value: string): string =>
  terminalSafeLine(value).replaceAll(/\s+/g, ' ').trim()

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
    .map((run) => {
      const startLag = formatAutomationRunStartLag(run)
      return `${run.id}  ${run.automationId}  ${run.status}  ${run.trigger}  ${new Date(getAutomationRunListedAt(run)).toISOString()}\n${columnField(run.title)}${startLag ? `\nstartLag: ${startLag}` : ''}${run.waiting ? `\n${formatAutomationRunWaiting(run.status, run.waiting)}` : ''}${run.precheckResult ? `\nprecheck: ${formatAutomationRunPrecheck(run)}` : ''}${run.error ? `\nerror: ${run.error}` : ''}`
    })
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
