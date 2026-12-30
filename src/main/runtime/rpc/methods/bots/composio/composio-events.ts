import { SHARE_BY_BOT } from '../../../../../../shared/bots/sharing/bot-share-rpc-methods'
// `bots.composio.events*`: the card that sends a Composio trigger's events to one of the bot's
// webhooks. The bot asks for it; only the owner's click sets it up.
import {
  ComposioEventsByHand,
  ComposioEventsCard,
  ComposioEventsSetUp,
  ComposioEventsStatus
} from '../../../../../../shared/rpc-contract/bots-composio-params'
import { composioUserOfBot } from '../../../../../../shared/composio/composio-apps'
import { automationWebhookTrigger } from '../../../../../../shared/automation-event-triggers'
import type { Automation } from '../../../../../../shared/automations/automation-definition'
import type { WebhookWhere } from '../../../../../../shared/connector-webhook-contract'
import type { RuntimeCommandsPart } from '../../../../construction/runtime-commands-part'
import { defineMethod, InvalidArgumentError } from '../../../core'
import { composio, instanceOf, setupBot } from './bots-composio'
import { webhooksOf } from './composio-ingress'
import { composioPresserHome, startComposioSetupHome } from '../chats/setup-home'
import { ownerOnly } from '../access/caller-gates'
import { MEMBER_SCOPED } from '../../../callers/rpc-method-callers'

// Every bot's events in one Composio project reach the same address; this keeps this bot's own.
const USER_PATH = 'body.metadata.user_id'

export const BOT_COMPOSIO_EVENTS_METHODS = [
  defineMethod({
    name: 'bots.composio.events',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: ComposioEventsCard,
    handler: async (params, context) => {
      const bot = setupBot(params, context)
      const { bots, setup } = instanceOf(context.runtime)
      const config = parseConfig(params.config)
      const automation = webhooksOf(context.runtime).automationOf(params.hookId)
      if (automation.bot?.botId !== bot.id) {
        throw new InvalidArgumentError(
          'That webhook isn’t one of yours. `orca webhooks list` lists them.'
        )
      }
      const type = await bots.withKey((api) => api.triggerType(params.trigger))
      const added = await keepToBotsOwnEvents(context.runtime, automation, bot.id)
      await startComposioSetupHome(context, bot.id, params.callerSessionId)
      return setup.eventsCard(
        bot.id,
        params.hookId,
        {
          slug: params.trigger,
          name: type.name,
          ...(config ? { config: JSON.stringify(config) } : {})
        },
        added
      )
    }
  }),
  defineMethod({
    name: 'bots.composio.eventsStatus',
    permission: 'workspace',
    share: SHARE_BY_BOT,
    callers: { phone: 'execution-host', teammate: MEMBER_SCOPED },
    params: ComposioEventsStatus,
    handler: ({ botId, hookId, trigger }, context) => {
      composio(context, botId)
      return instanceOf(context.runtime).events.status(botId, hookId, trigger)
    }
  }),
  defineMethod({
    name: 'bots.composio.setUpEvents',
    permission: 'workspace',
    share: SHARE_BY_BOT,
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: ComposioEventsSetUp,
    handler: async ({ botId, hookId, trigger, config, replace, byHand }, context) => {
      ownerOnly(context, 'Only your owner answers setup cards, in Orca.')
      composio(context, botId)
      const home = await composioPresserHome(context, botId)
      const { bots, events, setup } = instanceOf(context.runtime)
      const settings = parseConfig(config) ?? {}
      await (byHand
        ? events.finishByHand(botId, hookId, trigger, settings, byHand)
        : events.setUp(botId, hookId, trigger, settings, replace === true))
      context.runtime.parts.bots.notifyBotsChanged({ kinds: ['settings'] })
      const name = await bots
        .withKey((api) => api.triggerType(trigger))
        .then(
          (type) => type.name,
          () => trigger
        )
      await setup.in(home).eventsSetUp(botId, hookId, { slug: trigger, name })
      return { done: true }
    }
  }),
  defineMethod({
    name: 'bots.composio.eventsByHand',
    permission: 'workspace',
    share: SHARE_BY_BOT,
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: ComposioEventsByHand,
    handler: async ({ botId, hookId }, context) => {
      ownerOnly(context, 'Only your owner answers setup cards, in Orca.')
      composio(context, botId)
      const home = await composioPresserHome(context, botId)
      const { events, setup } = instanceOf(context.runtime)
      const ingress = await events.byHand(botId, hookId)
      context.runtime.parts.bots.notifyBotsChanged({ kinds: ['settings'] })
      await setup.in(home).eventsByHand(botId, ingress)
      return { hookId: ingress }
    }
  })
]

/**
 * Orca's own filter on the hook: only the bot's Composio user's events start it, whatever the
 * bot's --on said, since every bot's events in the project reach one address. The clause added,
 * or undefined when it was there.
 */
export async function keepToBotsOwnEvents(
  runtime: { parts: { commands: Pick<RuntimeCommandsPart, 'automations'> } },
  automation: Automation,
  botId: string
): Promise<string | undefined> {
  const user = composioUserOfBot(botId)
  const rule = automationWebhookTrigger(automation)
  if (!rule || (rule.where ?? []).some((clause) => sameClause(clause, user))) {
    return undefined
  }
  const clause: WebhookWhere = { path: USER_PATH, op: '=', values: [user] }
  await runtime.parts.commands.automations.update(automation.id, {
    on: (automation.on ?? []).map((trigger) =>
      trigger === rule ? { ...rule, where: [...(rule.where ?? []), clause] } : trigger
    )
  })
  return `where="${USER_PATH} = ${user}"`
}

const sameClause = (clause: WebhookWhere, user: string) =>
  clause.path === USER_PATH && clause.op === '=' && clause.values?.[0] === user

/** A trigger's settings, as the bot wrote them: a JSON object, or nothing. */
function parseConfig(raw: string | undefined): Record<string, unknown> | undefined {
  if (!raw) {
    return undefined
  }
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    throw new InvalidArgumentError('--config takes a JSON object.')
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new InvalidArgumentError('--config takes a JSON object.')
  }
  return Object.fromEntries(Object.entries(value))
}
