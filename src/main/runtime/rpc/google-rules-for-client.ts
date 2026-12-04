// A client from before Google or orchestration rules counts every such rule as a missing connector
// and throws naming it, so it gets each automation without them. Local callers and newer clients see all.
import { isGoogleTrigger } from '../../../shared/automation-google-triggers'
import {
  isOrchestrationTrigger,
  ORCHESTRATION_TRIGGERS_RUNTIME_CAPABILITY
} from '../../../shared/automation-orchestration-triggers'
import type { Automation } from '../../../shared/automations/automation-definition'
import { GOOGLE_TRIGGERS_RUNTIME_CAPABILITY } from '../../../shared/google/google-connect-types'
import type { RpcContext } from './core'

export function readsGoogleRules(context: Pick<RpcContext, 'clientCapabilities'>): boolean {
  return (
    context.clientCapabilities === undefined ||
    context.clientCapabilities.includes(GOOGLE_TRIGGERS_RUNTIME_CAPABILITY)
  )
}

function readsOrchestrationRules(context: Pick<RpcContext, 'clientCapabilities'>): boolean {
  return (
    context.clientCapabilities === undefined ||
    context.clientCapabilities.includes(ORCHESTRATION_TRIGGERS_RUNTIME_CAPABILITY)
  )
}

function withoutLocalRules<A extends Pick<Automation, 'on'>>(
  automation: A,
  context: Pick<RpcContext, 'clientCapabilities'>
): A {
  const hide = (rule: NonNullable<A['on']>[number]): boolean =>
    (!readsGoogleRules(context) && isGoogleTrigger(rule)) ||
    (!readsOrchestrationRules(context) && isOrchestrationTrigger(rule))
  if (!automation.on?.some(hide)) {
    return automation
  }
  return { ...automation, on: automation.on.filter((rule) => !hide(rule)) }
}

export function automationForClient<A extends Pick<Automation, 'on'>>(
  automation: A,
  context: Pick<RpcContext, 'clientCapabilities'>
): A {
  return withoutLocalRules(automation, context)
}
