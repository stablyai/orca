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

function formatEndedWait(run: AutomationRun): string | null {
  const wait = run.endedWait
  if (!wait) {
    return null
  }
  const bot = wait.botName ?? wait.botId
  return `ended wait: ${columnField(wait.name)}${bot ? `  bot: ${columnField(bot)}` : ''}`
}

export function formatAutomationRuns(result: { runs: readonly AutomationRun[] }): string {
  if (result.runs.length === 0) {
    return 'No automation runs found.'
  }
  return result.runs
    .map((run) => {
      const endedWait = formatEndedWait(run)
      return `${run.id}  ${run.automationId}  ${run.status}  ${run.trigger}  ${new Date(getAutomationRunListedAt(run)).toISOString()}\n${columnField(run.title)}${endedWait ? `\n${endedWait}` : ''}${run.waiting ? `\n${formatAutomationRunWaiting(run.status, run.waiting)}` : ''}${run.precheckResult ? `\nprecheck: ${formatAutomationRunPrecheck(run)}` : ''}${run.error ? `\nerror: ${run.error}` : ''}`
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
