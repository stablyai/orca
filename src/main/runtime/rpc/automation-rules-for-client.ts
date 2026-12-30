// A client from before a rule's source counts it as a missing connector and throws naming it, so it
// gets each automation without those rules. Local callers and newer clients see all.
import { isDeepStrictEqual } from 'node:util'
import { isGoogleTrigger } from '#shared/automation-google-triggers'
import {
  FLEET_TRIGGERS_RUNTIME_CAPABILITY,
  isFleetTrigger
} from '#shared/automation-fleet-triggers'
import type { Automation, AutomationUpdateInput } from '#shared/automations/automation-definition'
import type { BotActivityRead } from '#shared/bots/work/bot-activity-schema'
import {
  AUTOMATION_CHAT_APP_MESSAGES_RUNTIME_CAPABILITY,
  AUTOMATION_TEAMS_MESSAGES_RUNTIME_CAPABILITY,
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
    (rule.source === 'teams' && !reads(AUTOMATION_TEAMS_MESSAGES_RUNTIME_CAPABILITY)) ||
    (isFleetTrigger(rule) && !reads(FLEET_TRIGGERS_RUNTIME_CAPABILITY))
  const on = automation.on.filter((rule) => !hidden(rule))
  return on.length === automation.on.length ? automation : { ...automation, on }
}

/** The rules an edit saves; undefined leaves the saved ones. Throws when the edit would lose or move
 *  a rule its client was not shown. Whoever adds a field to an edit that can do so checks it here. */
export function rulesFromClient(
  automation: Pick<Automation, 'on' | 'once' | 'bot'>,
  { on, once, bot }: Pick<AutomationUpdateInput, 'on' | 'once' | 'bot'>,
  context: Pick<RpcContext, 'clientCapabilities'>
): AutomationUpdateInput['on'] {
  const shown = automationForClient(automation, context)
  if (shown === automation) {
    return on
  }
  if (
    (on && !isDeepStrictEqual(on, shown.on)) ||
    (once !== undefined && Boolean(once) !== Boolean(automation.once)) ||
    (bot && bot.botId !== automation.bot?.botId)
  ) {
    throw new Error(
      "This automation uses features your version of Orca doesn't support. Update Orca to edit it."
    )
  }
  return undefined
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
