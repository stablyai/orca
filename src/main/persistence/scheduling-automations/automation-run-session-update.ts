import { isDeepStrictEqual } from 'node:util'
import {
  isFinalAutomationRunStatus,
  type AutomationRun
} from '../../../shared/automations/history/automation-run'

function withoutSession(run: AutomationRun): AutomationRun {
  return {
    ...run,
    session: undefined,
    terminalSessionId: null,
    terminalPaneKey: null,
    terminalPtyId: null
  }
}

/** A finished run's session timer moving on, or its closed terminal's references clearing, is not
 *  a run: the automation's last run time stays. */
export function isSessionOnlyRunUpdate(previous: AutomationRun, updated: AutomationRun): boolean {
  return (
    isFinalAutomationRunStatus(previous.status) &&
    isDeepStrictEqual(withoutSession(previous), withoutSession(updated))
  )
}
