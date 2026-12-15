import {
  isFailedAutomationRunStatus,
  type AutomationRun
} from '../../../../../shared/automations/history/automation-run'
import { automationRunErrorText } from './automation-run-error-copy'

/** Why a failed run failed; null for a run that did not fail. */
export function failedAutomationRunErrorText(
  run: Pick<AutomationRun, 'status' | 'error' | 'errorCode' | 'errorParams'>,
  /** Names the agent in prompts it is waiting on, e.g. "Claude". */
  agentLabel?: string
): string | null {
  return isFailedAutomationRunStatus(run.status) ? automationRunErrorText(run, agentLabel) : null
}
