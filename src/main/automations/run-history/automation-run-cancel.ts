import {
  AUTOMATION_RUN_CANCELLED_ERROR,
  isFinalAutomationRunStatus,
  type AutomationRun
} from '../../../shared/automations/history/automation-run'
import type { AutomationService } from '../automation-service'

/** Ends a run still shown as running, such as one a restart left stuck; its agent keeps running.
 *  The final status also ends its completion watch. A finished run is left as it is. */
export async function cancelAutomationRun(
  service: Pick<AutomationService, 'markDispatchResult'>,
  runs: readonly AutomationRun[],
  runId: string
): Promise<AutomationRun> {
  const run = runs.find((entry) => entry.id === runId)
  if (!run) {
    throw new Error('Automation run not found.')
  }
  if (isFinalAutomationRunStatus(run.status)) {
    return run
  }
  return service.markDispatchResult({
    runId,
    status: 'dispatch_failed',
    error: AUTOMATION_RUN_CANCELLED_ERROR
  })
}
