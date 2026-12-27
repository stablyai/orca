import type {
  AutomationPrecheckResult,
  AutomationRun
} from '../../shared/automations/history/automation-run'
import { terminalSafeLine } from '../../shared/terminal/output/terminal-safe-text'
import { formatAutomationRunWaiting } from './automation-run-waiting-format'

/** A column field on one line: a line break leaves the indent after it, which would shift the next column. */
export const columnField = (value: string): string =>
  terminalSafeLine(value).replaceAll(/\s+/g, ' ').trim()

/** The five-stage record as zero or one `stages:` line: precheck gate, artifact, verify and
 *  delivery exactly as the run persisted them. */
export function formatAutomationRunStageLines(run: AutomationRun): string[] {
  const delivery = run.delivery
  const parts = [
    run.precheckState && `precheck=${run.precheckState}`,
    run.artifact && `artifact=${run.artifact.kind}`,
    run.verifyState && `verify=${run.verifyState}`,
    delivery && `delivery=${delivery.state}→${delivery.target}`,
    run.failureStage && `stoppedAt=${run.failureStage}`
  ].filter((part): part is string => typeof part === 'string')
  return parts.length > 0 ? [`stages: ${parts.join(' ')}`] : []
}

export function formatAutomationRunPrecheck(result: AutomationPrecheckResult): string {
  const outcome = result.timedOut
    ? 'timed out'
    : result.error
      ? 'error'
      : `exit ${result.exitCode ?? 'unknown'}`
  const output = result.stderr.trim() || result.stdout.trim()
  return output ? `${outcome}; ${output}` : outcome
}

export function formatAutomationRunsPage(result: {
  runs: AutomationRun[]
  nextCursor: string | null
}): string {
  const runs = formatAutomationRuns(result)
  return result.nextCursor ? `${runs}\n\nNext page: --cursor ${result.nextCursor}` : runs
}

export function formatAutomationRuns(result: { runs: AutomationRun[] }): string {
  if (result.runs.length === 0) {
    return 'No automation runs found.'
  }
  return result.runs
    .map((run) => {
      const stages = formatAutomationRunStageLines(run)
      return `${run.id}  ${run.automationId}  ${run.status}  ${run.trigger}  ${new Date(run.scheduledFor).toISOString()}\n${columnField(run.title)}${run.waiting ? `\n${formatAutomationRunWaiting(run.status, run.waiting)}` : ''}${run.precheckResult ? `\nprecheck: ${formatAutomationRunPrecheck(run.precheckResult)}` : ''}${stages.length > 0 ? `\n${stages[0]}` : ''}${run.error ? `\nerror: ${run.error}` : ''}`
    })
    .join('\n\n')
}
