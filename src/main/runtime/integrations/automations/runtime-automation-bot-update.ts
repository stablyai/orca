// The bot part of an update to a bot's automation: its agent and folder follow the bot, and its
// rules, places and chosen chat are looked up as on create.
import type {
  Automation,
  AutomationBotTarget,
  AutomationUpdateInput
} from '#shared/automations/automation-definition'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { botAutomationSetup } from '#shared/bots/settings/bot-agent-setup'
import { resultPlaceApp } from '../../../bots/runs/bot-result-place'
import { assertCodeAccess } from '../../../automations/github-code-access'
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
import type { Bot } from '#shared/bot-types'
import {
  assertBotAutomationAgentExists,
  assertBotHearsEventTriggers,
  assertNoBotOwnedSettings,
  botAutomationAgent,
  botAutomationTarget,
  requireAutomationBot,
  withCheckedBotChat
} from './runtime-automation-target'

/** Whose automation it is was stamped from the chat that made it; an edit never changes it. Whom its
 *  runs are for changes only as `editedFor` says. */
function withSavedHome(
  target: AutomationBotTarget,
  saved: AutomationBotTarget
): AutomationBotTarget {
  const { home: _sent, isFor: now, ...rest } = target
  const isFor = now ?? saved.isFor
  return {
    ...rest,
    ...(saved.home ? { home: saved.home } : {}),
    ...(isFor && isFor.kind !== 'owner' ? { isFor } : {})
  }
}

type BotAutomationLookups = Pick<
  RuntimeAutomationController,
  | 'webhooks'
  | 'triggerPeople'
  | 'localTriggerRefs'
  | 'cloudTriggers'
  | 'gitHubState'
  | 'placeRefs'
  | 'resultPlaces'
  | 'botChat'
>

/** The rules and bot target a new automation is saved with, looked up for its bot. */
export async function botAutomationCreateRules(
  lookups: BotAutomationLookups,
  bot: Bot | null,
  input: RuntimeAutomationCreateInput
) {
  // Only a bot automation can take rules its owner's own pull requests start.
  assertCloudTakesTriggers(
    bot
      ? lookups.cloudTriggers()
      : {
          own: true,
          github2: true,
          workflows: true,
          ciFinished: true,
          releases: true,
          except: true,
          project: true
        },
    input.on
  )
  const people = bot ? await withTriggerPeople(lookups.triggerPeople(bot), input.on) : input.on
  const rules = bot && people ? await lookups.localTriggerRefs(bot, people) : people
  const inChat = await withCheckedBotChat(input.bot, bot, lookups.botChat)
  const placed = bot
    ? await withPatchPlaceRefs(
        lookups.placeRefs(),
        bot.id,
        { on: rules, bot: inChat },
        undefined,
        (...asked) => lookups.resultPlaces(bot, input.askers, ...asked)
      )
    : {}
  if (bot) {
    await assertCodeAccess(lookups.gitHubState, bot, placed.on)
  }
  return { on: placed.on ?? rules, bot: placed.bot ?? inChat }
}

export async function patchBotAutomationUpdate(
  lookups: BotAutomationLookups,
  store: RuntimeStore,
  current: Automation & { bot: AutomationBotTarget },
  updates: RuntimeAutomationUpdateInput,
  patch: AutomationUpdateInput
): Promise<void> {
  // A deleted bot still lets its automation be paused or renamed.
  const bot = updates.bot
    ? requireAutomationBot(store, updates.bot)
    : store.getBots().find((entry) => entry.id === current.bot.botId)
  // A new target decides the agent and is refused with a setup in a chat; any other edit, such as
  // pausing it, keeps the saved one as it is.
  const agent = !bot
    ? current.agentId
    : patch.bot
      ? botAutomationAgent(patch.bot, bot)
      : botAutomationSetup(current.bot, bot).agent
  if (patch.bot) {
    assertBotAutomationAgentExists(store, patch.bot, current.bot)
  }
  assertNoBotOwnedSettings(updates, agent)
  patch.bot &&= await withCheckedBotChat(
    withSavedHome(patch.bot, current.bot),
    bot,
    lookups.botChat,
    current.bot
  )
  if (bot) {
    assertBotHearsEventTriggers(lookups.webhooks.hearing(bot), updates.on)
    patch.agentId = agent
    patch.workspaceId = botAutomationTarget(bot).workspaceId
    if (patch.on) {
      assertCloudTakesTriggers(lookups.cloudTriggers(), patch.on, current.on)
      const people = await withTriggerPeople(lookups.triggerPeople(bot), patch.on, current.on)
      patch.on = people && (await lookups.localTriggerRefs(bot, people, current.on))
    }
  }
  Object.assign(
    patch,
    await withPatchPlaceRefs(
      lookups.placeRefs(),
      current.bot.botId,
      patch,
      current,
      bot && ((...asked) => lookups.resultPlaces(bot, updates.askers, ...asked))
    )
  )
  if (bot) {
    // Another bot can listen in other accounts, so what was saved for the last one says nothing of it.
    const moved = bot.id !== current.bot.botId
    await assertCodeAccess(
      lookups.gitHubState,
      bot,
      patch.on ?? (moved ? current.on : undefined),
      moved ? [] : current.on
    )
  }
  // Whoever changes what is posted there must see the place, also one the edit keeps; outside Slack
  // another bot must reach it too.
  const place = patch.bot?.resultsTo ?? current.bot.resultsTo
  if (!bot || typeof place !== 'object' || !('channel' in place)) {
    return
  }
  const moved = bot.id !== current.bot.botId && resultPlaceApp(place) !== 'slack'
  if (updates.askers || moved) {
    const words = place.ref ?? place.channel
    await lookups.resultPlaces(bot, updates.askers, words, async () => place)
  }
}
