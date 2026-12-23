import { isDeepStrictEqual } from 'node:util'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'

function withoutRetention(run: AutomationRun): AutomationRun {
  return {
    ...run,
    session: undefined,
    terminalSessionId: null,
    terminalPaneKey: null,
    terminalPtyId: null,
    outputSnapshot: null
  }
}

/** A run's session timer moving on, its closing screen saved, or its terminal's references clearing
 *  is not a run: the automation's last run time stays. */
export function isSessionOnlyRunUpdate(previous: AutomationRun, updated: AutomationRun): boolean {
  return (
    previous.status === updated.status &&
    isDeepStrictEqual(withoutRetention(previous), withoutRetention(updated))
  )
}
