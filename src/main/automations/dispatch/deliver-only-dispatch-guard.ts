import type { Automation } from '../../../shared/automations/automation-definition'
import type { BotDeliverOnlyOutcome } from '../bot-deliver-only'
import type { AutomationRunTargetResult } from '../ownership/run-target-resolution'
import {
  AutomationDispatchRefusedError,
  type AutomationLaunchContext
} from './automation-launch-runner'

type RunTarget = Extract<AutomationRunTargetResult, { ok: true }>

/** Wraps deliver-only execution so target/run/definition admission is rechecked right before delivery. */
export function wrapGuardedDeliverOnly<Target extends RunTarget>(input: {
  automationId: string
  readLatestAutomation: () => Automation | undefined
  admitLatestTarget: () => Target
  deliverOnly: NonNullable<AutomationLaunchContext<Target>['deliverOnly']>
}): NonNullable<AutomationLaunchContext<Target>['deliverOnly']> {
  return async (request): Promise<BotDeliverOnlyOutcome> => {
    const latestAutomation = input.readLatestAutomation()
    if (!latestAutomation?.bot?.deliverOnly?.enabled) {
      return {
        outcome: 'failed',
        error: 'Deliver-only mode was disabled before delivery.',
        allowFallback: false,
        outputSnapshot: null
      }
    }
    try {
      const latestTarget = input.admitLatestTarget()
      return await input.deliverOnly({
        ...request,
        automation: latestAutomation,
        target: latestTarget
      })
    } catch (error) {
      if (error instanceof AutomationDispatchRefusedError) {
        return {
          outcome: 'failed',
          error: error.failure.error,
          refusal: error.failure,
          allowFallback: false,
          outputSnapshot: null
        }
      }
      return {
        outcome: 'failed',
        error: error instanceof Error ? error.message : 'Automation dispatch was cancelled.',
        allowFallback: false,
        outputSnapshot: null
      }
    }
  }
}
