import { isDeepStrictEqual } from 'node:util'
import {
  isFinalAutomationRunStatus,
  type AutomationRun
} from '../../../shared/automations/history/automation-run'

/** A finished run's session timer moving on is not a run: the automation's last run time stays. */
export function isSessionOnlyRunUpdate(previous: AutomationRun, updated: AutomationRun): boolean {
  return (
    isFinalAutomationRunStatus(previous.status) &&
    isDeepStrictEqual({ ...previous, session: undefined }, { ...updated, session: undefined })
  )
}
