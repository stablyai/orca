// A client from before a rule's source counts it as a missing connector and throws naming it, so it
// gets each automation without those rules. Local callers and newer clients see all.
import { isLocalChatTrigger } from '../../../shared/automation-event-triggers'
import { isGoogleTrigger } from '../../../shared/automation-google-triggers'
import type { Automation } from '../../../shared/automations/automation-definition'
import { AUTOMATION_CHAT_APP_MESSAGES_RUNTIME_CAPABILITY } from '../../../shared/automations/automation-runtime-capabilities'
import { GOOGLE_TRIGGERS_RUNTIME_CAPABILITY } from '../../../shared/google/google-connect-types'
import type { RpcContext } from './core'

export function automationForClient<A extends Pick<Automation, 'on'>>(
  automation: A,
  { clientCapabilities }: Pick<RpcContext, 'clientCapabilities'>
): A {
  if (!clientCapabilities || !automation.on) {
    return automation
  }
  const hides = [
    ...(clientCapabilities.includes(GOOGLE_TRIGGERS_RUNTIME_CAPABILITY) ? [] : [isGoogleTrigger]),
    ...(clientCapabilities.includes(AUTOMATION_CHAT_APP_MESSAGES_RUNTIME_CAPABILITY)
      ? []
      : [isLocalChatTrigger])
  ]
  const on = automation.on.filter((rule) => !hides.some((hidden) => hidden(rule)))
  return on.length === automation.on.length ? automation : { ...automation, on }
}
