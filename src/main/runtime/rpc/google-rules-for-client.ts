// A client from before Google or item rules counts each such rule as a missing connector and throws
// naming it, so it gets each automation without them. Local callers and newer clients see all.
import { isGoogleTrigger } from '../../../shared/automation-google-triggers'
import {
  isItemTrigger,
  ITEM_TRIGGERS_RUNTIME_CAPABILITY
} from '../../../shared/automation-item-triggers'
import type { Automation } from '../../../shared/automations/automation-definition'
import { GOOGLE_TRIGGERS_RUNTIME_CAPABILITY } from '../../../shared/google/google-connect-types'
import type { RpcContext } from './core'

function reads(context: Pick<RpcContext, 'clientCapabilities'>, capability: string): boolean {
  return context.clientCapabilities === undefined || context.clientCapabilities.includes(capability)
}

/** Whether this client reads every rule a host keeps, so automations go to it as they are. */
export function readsHostRules(context: Pick<RpcContext, 'clientCapabilities'>): boolean {
  return (
    reads(context, GOOGLE_TRIGGERS_RUNTIME_CAPABILITY) &&
    reads(context, ITEM_TRIGGERS_RUNTIME_CAPABILITY)
  )
}

export function automationForClient<A extends Pick<Automation, 'on'>>(
  automation: A,
  context: Pick<RpcContext, 'clientCapabilities'>
): A {
  const google = reads(context, GOOGLE_TRIGGERS_RUNTIME_CAPABILITY)
  const item = reads(context, ITEM_TRIGGERS_RUNTIME_CAPABILITY)
  const unread = (rule: { source: string }) =>
    (!google && isGoogleTrigger(rule)) || (!item && isItemTrigger(rule))
  if (!automation.on?.some(unread)) {
    return automation
  }
  return { ...automation, on: automation.on.filter((rule) => !unread(rule)) }
}
