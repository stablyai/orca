// Bot automations' event rules as a hello lists them, and a trigger delivery as the event a run quotes.
import type {
  ConnectorDelivery,
  ConnectorTrigger
} from '../../shared/connectors/connector-cloud-contract'
import type { Automation } from '../../shared/automations/automation-definition'
import type { Bot } from '../../shared/bot-types'
import {
  isWebhookTrigger,
  takesOwnEvents,
  isLocalChatTrigger,
  type AutomationCloudEventTrigger,
  type AutomationWebhookTrigger,
  type AutomationRunEvent
} from '../../shared/automation-event-triggers'
import { isGoogleTrigger } from '../../shared/automation-google-triggers'
import { hookIdOfRule, webhookActorId } from '../../shared/connector-webhook-contract'
import { botTakesGitHubRepo, mergedGitHubRepo } from '#shared/bots/connectors/bot-github-repos'

type CloudRule = AutomationCloudEventTrigger | AutomationWebhookTrigger

/** `account`: the Orca account whose cloud delivered it. */
export type TriggerDelivery = Extract<ConnectorDelivery, { kind: 'trigger' }> & { account?: string }

// Names are only for showing a rule here; the cloud matches by refs and ids.
function withoutNames(trigger: CloudRule): CloudRule {
  if (isWebhookTrigger(trigger) || !trigger.names) {
    return trigger
  }
  const sent = { ...trigger }
  delete sent.names
  return sent
}

/**
 * Enabled bot automations' rules; a paused one lists none, so nothing is queued for it. Google,
 * Feishu/Lark rules are checked on this host and never sent. Its webhook
 * rule stays only until the cloud confirms the hook's own pause, so the pause, not the hello, stops it.
 */
export function connectorTriggers(
  automations: readonly Pick<
    Automation,
    'id' | 'enabled' | 'bot' | 'on' | 'missedRunGraceMinutes'
  >[],
  pausing: (hookId: string) => boolean = () => false
): ConnectorTrigger[] {
  return automations.flatMap(({ id, enabled, bot, on, missedRunGraceMinutes }) =>
    bot
      ? (on ?? [])
          .filter(
            (trigger): trigger is CloudRule =>
              !isGoogleTrigger(trigger) && !isLocalChatTrigger(trigger)
          )
          .filter((trigger) => enabled || pausing(hookIdOfRule(trigger.id) ?? ''))
          .map((trigger) => ({
            ...withoutNames(trigger),
            automationId: id,
            botId: bot.botId,
            graceMinutes: missedRunGraceMinutes,
            ...(bot.resultsTo === 'thread' && trigger.source !== 'webhook'
              ? { inThread: true as const }
              : {})
          }))
      : []
  )
}

/** Anyone when the rule names no one; else the people its `from` names, and its owner when it takes
 *  their own events; never anyone its `exceptFrom` names. The owner's own pull request only ever
 *  reaches a rule that still takes theirs, never one from=me came off while it was on its way. */
function fromPeople(
  trigger: AutomationCloudEventTrigger,
  actorId: string,
  fromOwner: boolean
): boolean {
  if (fromOwner && takesOwnEvents(trigger) && trigger.fromOwner !== true) {
    return false
  }
  if (trigger.exceptFrom?.includes(actorId)) {
    return false
  }
  if (!trigger.from?.length && !trigger.fromOwner) {
    return true
  }
  return (trigger.from?.includes(actorId) ?? false) || (trigger.fromOwner === true && fromOwner)
}

/** The repository a GitHub event happened in, by every name the cloud gave it. */
function gitHubEventRepo(event: TriggerDelivery['event']) {
  return mergedGitHubRepo([
    event.pr?.repoId ? { repoId: event.pr.repoId } : undefined,
    event.subject,
    event.place,
    event.url
  ])
}

/**
 * Source and kind come from this Orca's own rule, never from the delivery. Null once the rule is gone,
 * the automation runs as another bot, the event isn't one the rule's own `from` or onOwnerMessage
 * takes, or it is in a GitHub repository the bot doesn't use; Who can ask gates only asking the bot,
 * not its triggers. A webhook call is no person's: the cloud checked the caller held the hook's key,
 * so only its own hook may act.
 */
export function triggerRunEvent(
  automations: readonly Pick<Automation, 'id' | 'bot' | 'on'>[],
  bots: readonly Pick<Bot, 'id' | 'github'>[],
  delivery: Pick<TriggerDelivery, 'automationId' | 'triggerId' | 'botId' | 'event'> &
    Partial<Pick<TriggerDelivery, 'conversation' | 'inThread' | 'owner' | 'account'>>
): AutomationRunEvent | null {
  // Of the PR's head, the run's event keeps only the repository.
  const { actorId, fromOwner, onOwnerMessage, webhook, pr, ...event } = delivery.event
  const automation = automations.find((entry) => entry.id === delivery.automationId)
  const bot = bots.find((entry) => entry.id === delivery.botId)
  const trigger =
    bot && automation?.bot?.botId === bot.id
      ? automation.on?.find((rule) => rule.id === delivery.triggerId)
      : undefined
  // The cloud never has a rule this host checks itself, so it can't deliver one.
  if (!trigger || !bot || isGoogleTrigger(trigger) || isLocalChatTrigger(trigger)) {
    return null
  }
  if (trigger.source === 'github' && !botTakesGitHubRepo(bot, gitHubEventRepo(delivery.event))) {
    return null
  }
  const hookId = hookIdOfRule(trigger.id)
  // A hook's call starts only its own hook's rule; any other rule takes no call fields.
  const allowed =
    trigger.source === 'webhook'
      ? hookId !== null && webhook !== undefined && !fromOwner && actorId === webhookActorId(hookId)
      : webhook === undefined &&
        fromPeople(trigger, actorId, fromOwner === true) &&
        (!trigger.onOwnerMessage || onOwnerMessage === true)
  if (!allowed) {
    return null
  }
  const run = {
    ...event,
    ...(pr ? { repoId: pr.repoId } : {}),
    triggerId: trigger.id,
    source: trigger.source,
    event: trigger.event,
    // A hook's actor id names the hook, not a person.
    ...(trigger.source === 'webhook' ? {} : { actorId, ...(fromOwner ? { fromOwner } : {}) })
  }
  // Only a conversation the cloud bound to the event's thread is one a run may answer in.
  const { conversation, owner, account } = delivery
  if (
    trigger.source === 'webhook' ||
    !delivery.inThread ||
    conversation?.source !== trigger.source
  ) {
    return run
  }
  return {
    ...run,
    conversation: { source: trigger.source, externalId: conversation.externalId },
    ...(account ? { account } : {}),
    ...(owner?.conversation.source === trigger.source
      ? {
          threadOwner: {
            conversation: { source: trigger.source, externalId: owner.conversation.externalId },
            actsFor: owner.actsFor
          }
        }
      : {})
  }
}

/** A trigger delivery's run: a hook's call through its ledger, any other event straight to its
 *  automation. False when no rule here takes it. */
export async function runTriggerDelivery(
  deps: {
    automations: readonly Pick<Automation, 'id' | 'bot' | 'on'>[]
    bots: readonly Pick<Bot, 'id' | 'github'>[]
    webhook: (delivery: TriggerDelivery, event: AutomationRunEvent) => boolean | Promise<boolean>
    run: (automationId: string, event: AutomationRunEvent) => Promise<unknown>
  },
  delivery: TriggerDelivery
): Promise<boolean> {
  const event = triggerRunEvent(deps.automations, deps.bots, delivery)
  if (!event) {
    return false
  }
  // Its ledger, not the run, confirms a call.
  if (event.source === 'webhook') {
    return deps.webhook(delivery, event)
  }
  return Boolean(await deps.run(delivery.automationId, event))
}
