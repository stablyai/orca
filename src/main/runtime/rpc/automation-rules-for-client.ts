// A client from before a rule's source counts it as a missing connector and throws naming it, so it
// gets each automation without those rules. Local callers and newer clients see all.
import { isGoogleTrigger } from '#shared/automation-google-triggers'
import {
  FLEET_TRIGGERS_RUNTIME_CAPABILITY,
  isFleetTrigger
} from '#shared/automation-fleet-triggers'
import type { BotActivityRead } from '#shared/bots/work/bot-activity-schema'
import {
  AUTOMATION_CHAT_APP_MESSAGES_RUNTIME_CAPABILITY,
  AUTOMATION_TELEGRAM_MESSAGES_RUNTIME_CAPABILITY
} from '#shared/automations/automation-runtime-capabilities'
import { GOOGLE_TRIGGERS_RUNTIME_CAPABILITY } from '#shared/google/google-connect-types'
import type { RuntimeCapability } from '#shared/remote-runtime/protocol/protocol-version'
import type { RpcContext } from './core'

export function automationForClient<A extends { on?: readonly { source: string }[] }>(
  automation: A,
  { clientCapabilities }: Pick<RpcContext, 'clientCapabilities'>
): A {
  if (!clientCapabilities || !automation.on) {
    return automation
  }
  const reads = (capability: RuntimeCapability): boolean => clientCapabilities.includes(capability)
  const hidden = (rule: { source: string }): boolean =>
    (isGoogleTrigger(rule) && !reads(GOOGLE_TRIGGERS_RUNTIME_CAPABILITY)) ||
    (rule.source === 'lark' && !reads(AUTOMATION_CHAT_APP_MESSAGES_RUNTIME_CAPABILITY)) ||
    (rule.source === 'telegram' && !reads(AUTOMATION_TELEGRAM_MESSAGES_RUNTIME_CAPABILITY)) ||
    (isFleetTrigger(rule) && !reads(FLEET_TRIGGERS_RUNTIME_CAPABILITY))
  const on = automation.on.filter((rule) => !hidden(rule))
  return on.length === automation.on.length ? automation : { ...automation, on }
}

export function botActivityForClient(
  activity: BotActivityRead,
  context: Pick<RpcContext, 'clientCapabilities'>
): BotActivityRead {
  const forClient = (rows: BotActivityRead['automations']) =>
    rows.map((row) => ({ ...row, automation: automationForClient(row.automation, context) }))
  return {
    ...activity,
    automations: forClient(activity.automations),
    waits: forClient(activity.waits)
  }
}
