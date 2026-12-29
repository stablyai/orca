// A client from before a rule's source counts it as a missing connector and throws naming it, so it
// gets each automation without those rules. Local callers and newer clients see all.
import { isDeepStrictEqual } from 'node:util'
import { isGoogleTrigger } from '#shared/automation-google-triggers'
import type { Automation, AutomationUpdateInput } from '#shared/automations/automation-definition'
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
    (rule.source === 'telegram' && !reads(AUTOMATION_TELEGRAM_MESSAGES_RUNTIME_CAPABILITY))
  const on = automation.on.filter((rule) => !hidden(rule))
  return on.length === automation.on.length ? automation : { ...automation, on }
}

// The fields of an edit that leave how an automation starts alone. Any other counts as its start, a new one too.
const NOT_THE_START = new Set(
  (
    'name prompt precheck enabled bot repo workspace workspaceMode baseBranch reuseSession agentId ' +
    'extraAgentArgs launchSetupPatch runContext sourceContext setupDecision setupTrustHash'
  ).split(' ')
)

/** An edit by a client that was not shown all of the automation's rules, less the start it sends back
 *  unchanged. Throws when it changes how the automation starts, or which bot runs it. */
export function automationEditFromClient<
  U extends Pick<AutomationUpdateInput, 'bot' | 'timezoneExplicit'>
>(automation: Automation, updates: U, context: Pick<RpcContext, 'clientCapabilities'>): U {
  const shown = automationForClient(automation, context)
  if (shown === automation) {
    return updates
  }
  const saved = new Map<string, unknown>(Object.entries(shown))
  const [rest = [], start = []] = [true, false].map((harmless) =>
    Object.entries(updates).filter(([field]) => NOT_THE_START.has(field) === harmless)
  )
  const changesStart = start.some(
    ([field, value]) =>
      value !== undefined &&
      // Until 1.4.290 every save sent its own computer's zone; one that somebody chose is explicit.
      (field !== 'timezone' || updates.timezoneExplicit) &&
      !isDeepStrictEqual(value, saved.get(field))
  )
  if (changesStart || (updates.bot && updates.bot.botId !== automation.bot?.botId)) {
    throw new Error(
      'This automation also starts on events this app does not know. Change how it starts in an up-to-date Orca on a computer. Nothing was changed.'
    )
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: some of the edit's own optional fields.
  return Object.fromEntries(rest) as U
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
