// A client from before Google (or fleet) rules counts each such rule as a missing connector and
// throws naming it, so it gets each automation without them. Local callers and newer clients see all.
import { isGoogleTrigger } from '../../../shared/automation-google-triggers'
import {
  FLEET_TRIGGERS_RUNTIME_CAPABILITY,
  isFleetTrigger
} from '../../../shared/automation-fleet-triggers'
import type { Automation } from '../../../shared/automations/automation-definition'
import { GOOGLE_TRIGGERS_RUNTIME_CAPABILITY } from '../../../shared/google/google-connect-types'
import type { RpcContext } from './core'

function reads(context: Pick<RpcContext, 'clientCapabilities'>, capability: string): boolean {
  return context.clientCapabilities === undefined || context.clientCapabilities.includes(capability)
}

export function automationForClient<A extends Pick<Automation, 'on'>>(
  automation: A,
  context: Pick<RpcContext, 'clientCapabilities'>
): A {
  const google = readsGoogleRules(context)
  const fleet = reads(context, FLEET_TRIGGERS_RUNTIME_CAPABILITY)
  const hidden = (rule: { source: string }) =>
    (!google && isGoogleTrigger(rule)) || (!fleet && isFleetTrigger(rule))
  if (!automation.on?.some(hidden)) {
    return automation
  }
  return { ...automation, on: automation.on.filter((rule) => !hidden(rule)) }
}

export function readsGoogleRules(context: Pick<RpcContext, 'clientCapabilities'>): boolean {
  return reads(context, GOOGLE_TRIGGERS_RUNTIME_CAPABILITY)
}
