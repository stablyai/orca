// The project's "Composio events" automation: Orca's one address for a Composio project's events.
// It runs nothing itself; the host hands each call to the automation of the bot it's for.
import { automationWebhookTrigger, EVENT_ONLY_SCHEDULE } from '#shared/automation-event-triggers'
import type { Bot } from '#shared/bot-types'
import { hookIdOfRule } from '#shared/connector-webhook-contract'
import type { Automation } from '#shared/automations/automation-definition'
import { BotFolderRefused } from '../../../../../bots/move/bot-move-folder'
import {
  ComposioIngressStore,
  type ComposioIngress
} from '../../../../../composio/composio-events-ingress'
import type { RuntimeCommandsPart } from '../../../../construction/runtime-commands-part'
import { InvalidArgumentError } from '../../../core'

type AutomationsRuntime = { parts: { commands: Pick<RuntimeCommandsPart, 'automations'> } }

const COMPOSIO_INGRESS_NAME = 'Composio events'

export function webhooksOf(runtime: AutomationsRuntime) {
  const service = runtime.parts.commands.automations.getWebhooks()
  if (!service) {
    throw new InvalidArgumentError('Webhooks aren’t available on this computer.')
  }
  return service
}

/** The agent a webhook belongs to; null for a hook this host doesn't have, or without webhooks. */
export function webhookAgentOf(runtime: AutomationsRuntime, hookId: string): string | null {
  try {
    return webhooksOf(runtime).automationOf(hookId).bot?.botId ?? null
  } catch {
    return null
  }
}

export async function createComposioIngress(
  runtime: AutomationsRuntime,
  bot: Bot
): Promise<ComposioIngress> {
  const automation = await runtime.parts.commands.automations.create({
    name: COMPOSIO_INGRESS_NAME,
    prompt:
      'Orca hands each Composio event to the automation of the bot it is for. This one only receives them; there is nothing to do.',
    agentId: bot.agent,
    bot: { botId: bot.id, runsIn: 'new', resultsTo: 'none' },
    ...EVENT_ONLY_SCHEDULE,
    on: [{ id: '', source: 'webhook', event: 'call', rev: 0 }]
  })
  const rule = automationWebhookTrigger(automation)
  const hookId = rule ? hookIdOfRule(rule.id) : null
  if (!hookId) {
    throw new Error('Orca couldn’t make the Composio events hook. Try again.')
  }
  return { automationId: automation.id, hookId }
}

/** The hook would go along with its bot, and the other bots here would hear of no event any more. */
export async function assertNoComposioEvents(
  automations: readonly Automation[],
  botId: string
): Promise<void> {
  const shared = await new ComposioIngressStore().automationIds()
  if (automations.some(({ id, bot }) => bot?.botId === botId && shared.has(id))) {
    throw new BotFolderRefused('invalid', 'composio')
  }
}
