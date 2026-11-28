// The bot part of an update to a bot's automation: its agent and folder follow the bot, and its
// rules, places and chosen chat are looked up as on create.
import type {
  Automation,
  AutomationBotTarget,
  AutomationUpdateInput
} from '../../../../shared/automations/automation-definition'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { botAutomationSetup } from '../../../../shared/bots/bot-agent-setup'
import { withPatchPlaceRefs } from '../../../automations/bot-automation-place-refs'
import {
  assertCloudTakesTriggers,
  withTriggerPeople
} from '../../../automations/bot-trigger-people'
import type { RuntimeAutomationController } from './runtime-automation-controller'
import type {
  RuntimeAutomationCreateInput,
  RuntimeAutomationUpdateInput
} from './runtime-automation-run-context'
import type { Bot } from '../../../../shared/bot-types'
import {
  routeToOriginThread,
  type OriginRouteOptions
} from '../../../automations/bot-automation-origin-thread'
import {
  assertBotHearsEventTriggers,
  assertNoBotOwnedSettings,
  botAutomationAgent,
  botAutomationTarget,
  requireAutomationBot,
  withCheckedBotChat
} from './runtime-automation-target'

type BotAutomationLookups = Pick<
  RuntimeAutomationController,
  'webhooks' | 'triggerPeople' | 'cloudTriggers' | 'placeRefs' | 'botChat'
>

/** The rules and bot target a new automation is saved with, looked up for its bot. */
export async function botAutomationCreateRules(
  lookups: BotAutomationLookups,
  bot: Bot | null,
  input: RuntimeAutomationCreateInput
) {
  // Only a bot automation can take rules its owner's own pull requests start.
  assertCloudTakesTriggers(
    bot ? lookups.cloudTriggers() : { own: true, github2: true, workflows: true, ciFinished: true },
    input.on
  )
  const rules = bot ? await withTriggerPeople(lookups.triggerPeople(bot), input.on) : input.on
  const requested = input.bot?.originThread ? withoutClientResultRef(input.bot) : input.bot
  const inChat = await withCheckedBotChat(requested, bot, lookups.botChat)
  const placed = bot
    ? await withPatchPlaceRefs(lookups.placeRefs(), bot.id, { on: rules, bot: inChat })
    : {}
  const on = placed.on ?? rules
  const routed = await inOriginThread(lookups, bot, placed.bot ?? inChat, {
    hasEvents: Boolean(on?.length),
    once: Boolean(input.once)
  })
  return { on, bot: routed }
}

/** A target made answering a thread, routed to answer there; its places must already be refs. */
async function inOriginThread(
  lookups: Pick<BotAutomationLookups, 'botChat'>,
  bot: Bot | null | undefined,
  target: AutomationBotTarget | undefined,
  options: OriginRouteOptions
): Promise<AutomationBotTarget | undefined> {
  if (!target?.originThread || !bot) {
    return target
  }
  const routed = routeToOriginThread(target, options)
  // The chat it continues is looked up for its title only when it lands there untitled.
  const chat = routed.chat
  if (!chat || chat.title || chat.sessionId !== target.originThread.sessionId) {
    return routed
  }
  const found = await lookups.botChat(bot, chat.sessionId)
  return found?.title ? { ...routed, chat: { ...chat, title: found.title } } : routed
}

/** Let place resolution recover a saved ref or resolve a new one. */
function withoutClientResultRef(
  target: AutomationBotTarget | undefined
): AutomationBotTarget | undefined {
  const place = target?.resultsTo
  if (!target || !place || typeof place !== 'object' || !('channel' in place)) {
    return target
  }
  return { ...target, resultsTo: { channel: place.channel } }
}

/** Whether an edit's target asks for what was saved: the same runs-in, chat and place by its value
 *  (a ref or name the host filled in later, such as the hello pass, is no new choice). */
function sameChoice(next: AutomationBotTarget, saved: AutomationBotTarget): boolean {
  const place = (target: AutomationBotTarget) =>
    typeof target.resultsTo === 'object'
      ? 'channel' in target.resultsTo
        ? `channel:${target.resultsTo.channel}`
        : `linear:${target.resultsTo.linearIssue}`
      : target.resultsTo
  return (
    next.runsIn === saved.runsIn &&
    next.chat?.sessionId === saved.chat?.sessionId &&
    place(next) === place(saved)
  )
}

export async function patchBotAutomationUpdate(
  lookups: BotAutomationLookups,
  store: RuntimeStore,
  current: Automation & { bot: AutomationBotTarget },
  updates: RuntimeAutomationUpdateInput,
  patch: AutomationUpdateInput,
  enrichingPlaces = false
): Promise<void> {
  // A deleted bot still lets its automation be paused or renamed.
  const bot = updates.bot
    ? requireAutomationBot(store, updates.bot)
    : store.getBots?.().find((entry) => entry.id === current.bot.botId)
  // A new target decides the agent and is refused with a setup in a chat; any other edit, such as
  // pausing it, keeps the saved one as it is.
  const agent = !bot
    ? current.agentId
    : patch.bot
      ? botAutomationAgent(patch.bot, bot)
      : botAutomationSetup(current.bot, bot).agent
  assertNoBotOwnedSettings(updates, agent)
  const routeChanged = patch.bot && !sameChoice(patch.bot, current.bot)
  const requested =
    current.bot.originThread && !enrichingPlaces ? withoutClientResultRef(patch.bot) : patch.bot
  patch.bot &&= withOriginThread(
    await withCheckedBotChat(requested, bot, lookups.botChat, current.bot),
    current.bot
  )
  if (bot) {
    assertBotHearsEventTriggers(lookups.webhooks.hearing(bot), updates.on)
    patch.agentId = agent
    patch.workspaceId = botAutomationTarget(bot).workspaceId
    if (patch.on) {
      assertCloudTakesTriggers(lookups.cloudTriggers(), patch.on, current.on)
      patch.on = await withTriggerPeople(lookups.triggerPeople(bot), patch.on, current.on)
    }
  }
  // The migration has already resolved these places and fenced the write against the saved target.
  if (enrichingPlaces) {
    return
  }
  Object.assign(
    patch,
    await withPatchPlaceRefs(lookups.placeRefs(), current.bot.botId, patch, current)
  )
  // An edit of where it runs or answers, or of whether events start it, is routed as on create; one
  // that asks for what was saved (a rename, or refs the host filled in) leaves its route alone.
  const hasEvents = Boolean((patch.on ?? current.on)?.length)
  const eventsChanged = patch.on !== undefined && hasEvents !== Boolean(current.on?.length)
  const options = {
    hasEvents,
    once: Boolean(patch.once ?? current.once)
  }
  const target = routeChanged || eventsChanged ? (patch.bot ?? current.bot) : undefined
  if (target) {
    const routed = await inOriginThread(lookups, bot, target, options)
    if (patch.bot || routed !== current.bot) {
      patch.bot = routed
    }
  }
}

/** Clients can't send the thread an automation was made in, so an edit keeps the saved one. */
export function withOriginThread<Target extends AutomationBotTarget | undefined>(
  next: Target,
  saved: Pick<AutomationBotTarget, 'originThread'>
): Target {
  return next && saved.originThread ? { ...next, originThread: saved.originThread } : next
}
