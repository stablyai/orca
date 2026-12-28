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
import { runtimeBotRunDeliveryDeps } from '../../bots/runs/bot-run-results'
import { redeliverBotRunResult } from '../../bots/runs/bot-run-result-redeliver'

export class AutomationRunRedeliveryError extends Error {}

export type AutomationRunRedeliveryOptions = {
  /** Required to repost a delivery recorded as 'unknown': the first attempt may already have
   *  landed, so an operator must confirm after reconciling before it can go out again. */
  confirmUnknown?: boolean
}

/** Only a bot run whose delivery was recorded as failed qualifies outright; 'unknown' needs the
 *  operator's confirmation. Anything else either has nothing to repost or cannot prove the first
 *  attempt did not land. */
export function automationRunRedeliveryEligible(
  run: AutomationRun,
  options?: AutomationRunRedeliveryOptions
): boolean {
  const state = run.delivery?.state
  return (
    (state === 'failed' || (state === 'unknown' && options?.confirmUnknown === true)) &&
    (run.outputSnapshot?.content.trim() ?? '') !== ''
  )
}

export async function redeliverAutomationRunResult(
  runtime: OrcaRuntimeService,
  service: Pick<AutomationService, 'markDispatchResult'>,
  automation: Automation,
  run: AutomationRun,
  bot: Bot,
  options?: AutomationRunRedeliveryOptions
): Promise<AutomationRun> {
  if (!automation.bot) {
    throw new AutomationRunRedeliveryError('Only bot automation runs deliver results.')
  }
  if (run.delivery?.state === 'unknown' && options?.confirmUnknown !== true) {
    throw new AutomationRunRedeliveryError(
      'This run’s delivery outcome is unknown; reconcile it, then redeliver with confirmation.'
    )
  }
  if (run.delivery?.state !== 'failed' && run.delivery?.state !== 'unknown') {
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
    outputSnapshot: completion.outputSnapshot ?? run.outputSnapshot,
    // The run's recorded verify outcome stands; a repost does not re-check the artifact.
    artifactCheckResult: run.artifactCheckResult ?? null
  }
  return service.markDispatchResult(result)
}
