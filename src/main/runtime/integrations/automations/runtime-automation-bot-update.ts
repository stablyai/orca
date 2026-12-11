// The bot part of an update to a bot's automation: its agent and folder follow the bot, and its
// rules, places and chosen chat are looked up as on create.
import type {
  Automation,
  AutomationBotTarget,
  AutomationUpdateInput
} from '../../../../shared/automations/automation-definition'
import { botSwitchCarryRefusals } from '../../../../shared/automations/automation-bot-switch-carry'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { botAutomationSetup } from '../../../../shared/bots/bot-agent-setup'
import { botEventTriggerRefusal, type BotConnectors } from '../../../../shared/bot-event-sources'
import {
  assertBotPlacesUnchanged,
  withPatchPlaceRefs
} from '../../../automations/bot-automation-place-refs'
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
  assertAutomationBotAtWrite,
  assertBotHearsEventTriggers,
  assertNoBotOwnedSettings,
  botAutomationAgent,
  botAutomationTarget,
  requireAutomationBot,
  withCheckedBotChat
} from './runtime-automation-target'

/** Whose automation it is was stamped from the chat that made it; an edit never changes it. */
function withSavedHome(
  target: AutomationBotTarget,
  saved: AutomationBotTarget
): AutomationBotTarget {
  const { home: _sent, ...rest } = target
  return saved.home ? { ...rest, home: saved.home } : rest
}

type BotAutomationLookups = Pick<
  RuntimeAutomationController,
  'webhooks' | 'triggerPeople' | 'cloudTriggers' | 'placeRefs' | 'botChat'
>

/** A bot switch must not keep a wait, a webhook, or rules the new bot cannot hear. */
export function assertBotSwitchCarried(
  stored: Pick<Automation, 'bot' | 'on' | 'once'>,
  patch: Pick<AutomationUpdateInput, 'bot' | 'on' | 'once'>,
  bot: BotConnectors
): void {
  const nextBotId = patch.bot?.botId
  if (!stored.bot || !nextBotId || nextBotId === stored.bot.botId) {
    return
  }
  const carry = botSwitchCarryRefusals(stored, bot, { on: patch.on, once: patch.once })
  const refusal =
    carry.wait ??
    carry.places ??
    carry.webhook ??
    carry.google ??
    botEventTriggerRefusal(bot, patch.on ?? stored.on ?? [])
  if (refusal) {
    throw new Error(refusal)
  }
}

/** The checks that have to see the record the write merges, after the lookups have awaited. */
export function assertBotUpdateWrite(
  live: Pick<Automation, 'bot' | 'on' | 'once'>,
  written: Pick<AutomationUpdateInput, 'bot' | 'on' | 'once'>,
  store: RuntimeStore | null,
  webhooks: BotAutomationLookups['webhooks'],
  unchangedSince: Pick<Automation, 'on' | 'bot'> | undefined
): void {
  assertBotPlacesUnchanged(live, unchangedSince)
  assertAutomationBotAtWrite(store, written.bot)
  const nextBot = written.bot
  if (live.bot && nextBot && nextBot.botId !== live.bot.botId) {
    assertBotSwitchCarried(live, written, webhooks.hearing(requireAutomationBot(store, nextBot)))
  }
}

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
          except: true,
          project: true
        },
    input.on
  )
  const rules = bot ? await withTriggerPeople(lookups.triggerPeople(bot), input.on) : input.on
  const inChat = await withCheckedBotChat(input.bot, bot, lookups.botChat)
  const placed = bot
    ? await withPatchPlaceRefs(lookups.placeRefs(), bot.id, { on: rules, bot: inChat })
    : {}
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
    : store.getBots?.().find((entry) => entry.id === current.bot.botId)
  // The request's own wait or rules, before lookups. The stored record is checked again at the write.
  if (bot) {
    assertBotSwitchCarried(
      { bot: current.bot, on: patch.on, once: patch.once },
      patch,
      lookups.webhooks.hearing(bot)
    )
  }
  // A new target decides the agent and is refused with a setup in a chat; any other edit, such as
  // pausing it, keeps the saved one as it is.
  const agent = !bot
    ? current.agentId
    : patch.bot
      ? botAutomationAgent(patch.bot, bot)
      : botAutomationSetup(current.bot, bot).agent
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
      patch.on = await withTriggerPeople(lookups.triggerPeople(bot), patch.on, current.on)
    }
  }
  // Places saved for another bot are looked up again for the one the edit moves to.
  const botId = patch.bot?.botId ?? current.bot.botId
  Object.assign(
    patch,
    await withPatchPlaceRefs(
      lookups.placeRefs(),
      botId,
      patch,
      botId === current.bot.botId ? current : undefined
    )
  )
}
