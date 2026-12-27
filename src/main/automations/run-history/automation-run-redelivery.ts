// Explicit redelivery of a bot run's recorded result: reposts the stored output under the same
// idempotency keys, never reruns the agent, and keeps the run's final status (a final run never
// reopens; delivery.state on the run is the recovery record).
import type { Automation } from '../../../shared/automations/automation-definition'
import type {
  AutomationDispatchResult,
  AutomationRun
} from '../../../shared/automations/history/automation-run'
import type { Bot } from '../../../shared/bot-types'
import type { AutomationService } from '../automation-service'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { runtimeBotRunDeliveryDeps } from '../../bots/bot-run-results'
import { redeliverBotRunResult } from '../../bots/bot-run-result-post'

export class AutomationRunRedeliveryError extends Error {}

/** Only a bot run whose delivery was recorded as failed qualifies: anything else either has
 *  nothing to repost or cannot prove the first attempt did not land. */
export function automationRunRedeliveryEligible(run: AutomationRun): boolean {
  return run.delivery?.state === 'failed' && run.outputSnapshot?.content.trim() !== ''
}

export async function redeliverAutomationRunResult(
  runtime: OrcaRuntimeService,
  service: Pick<AutomationService, 'markDispatchResult'>,
  automation: Automation,
  run: AutomationRun,
  bot: Bot
): Promise<AutomationRun> {
  if (!automation.bot) {
    throw new AutomationRunRedeliveryError('Only bot automation runs deliver results.')
  }
  if (run.delivery?.state !== 'failed') {
    throw new AutomationRunRedeliveryError('This run has no recorded failed delivery to redeliver.')
  }
  if (!run.outputSnapshot?.content.trim()) {
    throw new AutomationRunRedeliveryError('This run recorded no result to redeliver.')
  }
  const completion = await redeliverBotRunResult(runtimeBotRunDeliveryDeps(runtime), {
    automation,
    run,
    bot,
    sessionId: run.delivery.sessionId
  })
  const result: AutomationDispatchResult = {
    runId: run.id,
    expectedAutomationId: automation.id,
    // A final run keeps its status; the delivery record carries the recovery.
    status: run.status,
    delivery: completion.delivery ?? null,
    // A failed repost keeps its new reason; a sent one leaves the run's own error as history.
    error: completion.error ?? run.error,
    outputSnapshot: completion.outputSnapshot ?? run.outputSnapshot
  }
  return service.markDispatchResult(result)
}
