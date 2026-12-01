import {
  isFinalAutomationRunStatus,
  type AutomationRun
} from '../../../shared/automations/history/automation-run'
import { automationRunFailure } from '../../../shared/automations/history/automation-run-failure-copy'
import { isAutomationRunUnflushed } from '../../persistence/scheduling-automations/automation-run-ignored-results'
import type { AutomationService } from '../automation-service'

/** Ends a started run still shown as running, such as one a restart left stuck; its agent keeps running.
 *  The final status also ends its completion watch. A finished run is left as it is. */
export async function cancelAutomationRun(
  service: Pick<AutomationService, 'markDispatchResult'>,
  automationId: string,
  run: AutomationRun | null
): Promise<AutomationRun> {
  if (!run || run.automationId !== automationId) {
    throw new Error('Automation run not found.')
  }
  if (isFinalAutomationRunStatus(run.status)) {
    // Do not acknowledge a final run whose durable flush failed or is still in flight.
    if (isAutomationRunUnflushed(run)) {
      return service.markDispatchResult({
        runId: run.id,
        status: run.status,
        error: run.error,
        ...(run.errorCode ? { errorCode: run.errorCode } : {}),
        ...(run.errorParams ? { errorParams: run.errorParams } : {})
      })
    }
    return run
  }
  // A launch still under way records its chat or terminal when it returns; cancelling before that would
  // leave its agent unlinked from the run. Startup settles a launch a restart cut.
  if (run.status !== 'dispatched') {
    throw new Error('This run is still starting. Cancel it once it has started.')
  }
  return service.markDispatchResult({
    runId: run.id,
    status: 'dispatch_failed',
    ...automationRunFailure('runCancelled')
  })
}
