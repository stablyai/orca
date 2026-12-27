import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import { automationRunFailure } from '../../../shared/automations/history/automation-run-failure-copy'
import type { AutomationService } from '../automation-service'

/** Ends a started run still shown as running, such as one a restart left stuck; its agent keeps running.
 *  The final status also ends its completion watch. A finished run is left as it is. */
export async function cancelAutomationRun(
  service: Pick<AutomationService, 'markDispatchResult'>,
  automationId: string,
  runId: string
): Promise<AutomationRun> {
  return service.markDispatchResult({
    runId,
    expectedAutomationId: automationId,
    cancel: true,
    status: 'dispatch_failed',
    ...automationRunFailure('runCancelled')
  })
}
