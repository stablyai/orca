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
import { githubPRWatchRules } from '../../../../shared/automation-github-pr-watch'
import { GitHubAppRepositoryNotFoundError } from '../../../connector-cloud/connector-ref-resolution'
import {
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
  const subject = input.githubPRWatchSubject?.toLowerCase()
  const requestedRules = subject
    ? input.on?.map((rule) =>
        rule.source === 'github' && rule.subject?.toLowerCase() === subject
          ? { ...rule, subject }
          : rule
      )
    : input.on
  const rules = bot ? await withTriggerPeople(lookups.triggerPeople(bot), requestedRules) : input.on
  const inChat = await withCheckedBotChat(input.bot, bot, lookups.botChat)
  if (!bot) {
    return { on: rules, bot: inChat }
  }
  const resolve = lookups.placeRefs()
  try {
    const placed = await withPatchPlaceRefs(
      resolve,
      bot.id,
      { on: rules, bot: inChat },
      undefined,
      subject
    )
    return { on: placed.on ?? rules, bot: placed.bot ?? inChat }
  } catch (error) {
    if (
      !subject ||
      !input.once?.by ||
      !resolve ||
      !(error instanceof GitHubAppRepositoryNotFoundError)
    ) {
      throw error
    }
    const localRules = githubPRWatchRules(subject, rules ?? [])
    // A PR lookup can fail even when its repository is installed. Verify the repository separately.
    const repository = subject.split('#')[0]!
    try {
      await resolve(bot.id, 'github', 'place', repository)
    } catch (repoError) {
      if (!(repoError instanceof GitHubAppRepositoryNotFoundError)) {
        throw repoError
      }
      if (inChat?.resultsTo === 'thread') {
        throw new Error(
          'The GitHub App cannot reach this PR thread. Use --results-to chat or another saved destination.'
        )
      }
      const placed = await withPatchPlaceRefs(resolve, bot.id, { bot: inChat })
      const { armGitHubPRWatch } = await import('../../../github/pr-watch/github-bot-watch-read')
      try {
        const githubPRWatch = await armGitHubPRWatch(subject)
        return { on: localRules, bot: placed.bot ?? inChat, githubPRWatch }
      } catch (readError) {
        throw new Error(
          `The GitHub App cannot reach ${subject}, and this host could not start an authenticated watch. Check gh login and public PR access on the bot host.`,
          { cause: readError }
        )
      }
    }
    throw error
  }
}

export async function patchBotAutomationUpdate(
  lookups: BotAutomationLookups,
  store: RuntimeStore,
  current: Automation & { bot: AutomationBotTarget },
  updates: RuntimeAutomationUpdateInput,
  patch: AutomationUpdateInput
): Promise<void> {
  if (current.githubPRWatch) {
    if (updates.once && updates.once.by === undefined) {
      throw new Error('A local watch-pr needs a deadline. Use --once --by to change it.')
    }
    if (
      updates.on !== undefined ||
      updates.bot?.resultsTo === 'thread' ||
      (updates.bot && updates.bot.botId !== current.bot.botId)
    ) {
      throw new Error(
        'Remove and recreate this watch-pr to change its PR rules, bot or GitHub thread destination.'
      )
    }
    if (!current.enabled && updates.enabled === true) {
      const { rearmGitHubPRWatch } = await import('../../../github/pr-watch/github-bot-watch-read')
      patch.githubPRWatch = await rearmGitHubPRWatch(current.githubPRWatch)
    }
  }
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
  Object.assign(
    patch,
    await withPatchPlaceRefs(lookups.placeRefs(), current.bot.botId, patch, current)
  )
}
