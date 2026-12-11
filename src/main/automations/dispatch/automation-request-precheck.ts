import type {
  Automation,
  AutomationPrecheck
} from '../../../shared/automations/automation-definition'
import type { AutomationPrecheckResult } from '../../../shared/automations/history/automation-run'
import {
  isValidAutomationPrecheckInvocation,
  PRECHECK_IDENTITY_INVALID_ERROR,
  PRECHECK_OWNERSHIP_INVALID_ERROR,
  type AutomationPrecheckInvocation
} from '../../../shared/automations/launch/automation-precheck'
import type { Store } from '../../persistence/loading-store/store'
import { isOrcadFencedAutomation } from '../ownership/orcad-fenced-automation'
import type { AutomationRunTargetResult } from '../ownership/run-target-resolution'
import { failedPrecheckResult, runAutomationPrecheck } from './precheck-runner'

export type AutomationPrecheckDispatchRequest = {
  invocation: AutomationPrecheckInvocation
  precheck: AutomationPrecheck
  matchesClaim: (current: Automation) => boolean
}

export async function runAutomationRequestPrecheck(args: {
  store: Store
  invocation: AutomationPrecheckInvocation | null | undefined
  precheck: AutomationPrecheck
  isActive: () => boolean
  matchesClaim: (current: Automation) => boolean
  resolveTarget: (automation: Automation) => AutomationRunTargetResult
}): Promise<AutomationPrecheckResult> {
  const now = Date.now()
  if (!isValidAutomationPrecheckInvocation(args.invocation)) {
    return failedPrecheckResult(args.precheck, now, PRECHECK_IDENTITY_INVALID_ERROR)
  }
  const { store, invocation, precheck, isActive, matchesClaim, resolveTarget } = args
  if (!isActive()) {
    return failedPrecheckResult(precheck, now, PRECHECK_OWNERSHIP_INVALID_ERROR)
  }
  const automation = store.listAutomations().find((entry) => entry.id === invocation.automationId)
  if (!automation || isOrcadFencedAutomation(store, automation) || !matchesClaim(automation)) {
    return failedPrecheckResult(precheck, now, PRECHECK_OWNERSHIP_INVALID_ERROR)
  }
  const run = store
    .listAutomationRuns(invocation.automationId)
    .find((entry) => entry.id === invocation.runId)
  if (
    !run ||
    run.automationId !== invocation.automationId ||
    run.trigger !== 'scheduled' ||
    run.status !== 'dispatching' ||
    run.scheduledFor !== invocation.scheduledFor
  ) {
    return failedPrecheckResult(precheck, now, PRECHECK_OWNERSHIP_INVALID_ERROR)
  }
  const target = resolveTarget(automation)
  if (!target.ok) {
    return failedPrecheckResult(precheck, now, target.error)
  }
  return await runAutomationPrecheck({
    precheck,
    target:
      automation.executionTargetType === 'ssh'
        ? { type: 'ssh', cwd: target.cwd, connectionId: automation.executionTargetId }
        : { type: 'local', cwd: target.cwd },
    invocation
  })
}
