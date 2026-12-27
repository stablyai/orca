import type { AutomationRun } from '../../shared/automations/history/automation-run'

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
