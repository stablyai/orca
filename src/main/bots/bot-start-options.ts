// The model and options a bot's new conversation starts on.
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '../../shared/agent-launch/permissions/agent-chat-permission-mode'
import type { Bot } from '../../shared/bot-types'
import type { BotModelSource } from '../../shared/bots/bot-group-model-types'
import { botLaunchSeedOptions, type BotLaunch } from '../../shared/bots/bot-launch'
import {
  explicitStructuredLaunchSeedOptions,
  structuredLaunchSeedOptions
} from '../../shared/native-chat/input/session-options/native-chat-session-option-defaults'

type LaunchSettings = Parameters<typeof explicitStructuredLaunchSeedOptions>[0]

export type { BotModelSource }

export type BotStartOptionsContext = {
  /** Per-group/room model override; takes precedence over the bot's own and inherited defaults. */
  modelOverride?: string
  /** Validated model/options read from the bot's on-disk `bot.json` when the bot record has none. */
  botJsonLaunch?: BotLaunch
  /** Model from the bot's existing Home Chat on the same agent, used when no bot override is saved. */
  homeSessionModel?: string
  /** Interactive group rooms inherit the user's chat default when no bot or Settings > Agents default exists. */
  inheritChatDefault?: boolean
}

export type ResolvedBotModelSeed = {
  options: Record<string, string>
  model: string | null
  source: BotModelSource
}

function userDefaultLaunchOptions(
  settings: () => LaunchSettings,
  agent: Bot['agent'],
  inheritChatDefault: boolean
): Record<string, string> | undefined {
  if (!inheritChatDefault) {
    return explicitStructuredLaunchSeedOptions(settings(), agent)
  }
  const { [AGENT_CHAT_PERMISSION_MODE_OPTION_ID]: _permission, ...seed } =
    structuredLaunchSeedOptions(settings(), agent) ?? {}
  return Object.keys(seed).length > 0 ? seed : undefined
}

function mergedBotOwnOptions(
  storeLaunch: Bot['launch'],
  fileLaunch: BotLaunch | undefined
): Record<string, string> | undefined {
  const storeOwn = botLaunchSeedOptions(storeLaunch)
  const fileOwn = botLaunchSeedOptions(fileLaunch)
  if (!fileOwn) {
    return storeOwn
  }
  if (storeOwn?.model && fileOwn.model && storeOwn.model !== fileOwn.model) {
    return storeOwn
  }
  return { ...fileOwn, ...storeOwn }
}

/**
 * Resolves the effective model and launch options for a bot session, along with where the model came from:
 * 1. Explicit per-group override (`modelOverride`)
 * 2. Bot's own launch (`bot.launch`, `bot.json` model, or Home Chat model when inheriting)
 * 3. User's default for the agent (Settings > Agents, plus remembered chat default when `inheritChatDefault`)
 * 4. Agent's own CLI default (no model seed)
 */
export function resolveBotModelSeed(
  settings: () => LaunchSettings,
  bot: Pick<Bot, 'agent' | 'launch'>,
  context: BotStartOptionsContext = {}
): ResolvedBotModelSeed {
  const botOwn = mergedBotOwnOptions(bot.launch, context.botJsonLaunch)
  const groupModel = context.modelOverride?.trim()
  if (groupModel) {
    const options =
      botOwn?.model === groupModel ? { ...botOwn, model: groupModel } : { model: groupModel }
    return { options, model: groupModel, source: 'group' }
  }
  if (botOwn?.model) {
    return { options: { ...botOwn }, model: botOwn.model, source: 'bot' }
  }
  const homeModel = context.homeSessionModel?.trim()
  if (homeModel) {
    return { options: { ...botOwn, model: homeModel }, model: homeModel, source: 'bot' }
  }
  const fallback = userDefaultLaunchOptions(
    settings,
    bot.agent,
    context.inheritChatDefault === true
  )
  const options = { ...fallback, ...botOwn }
  return {
    options,
    model: options.model ?? null,
    source: options.model ? 'default' : 'agent-default'
  }
}

/**
 * The bot's own launch comes first. A conversation the owner opens keeps the chat defaults otherwise.
 * Background work (Look around, tidy-up, an automation's new conversation) never reads the model
 * remembered from the owner's last chat pick: without the bot's own model it takes the owner's
 * explicit default for the agent (Settings > Agents), else the agent's own default. Interactive group
 * rooms (`inheritChatDefault`) also inherit the bot's Home Chat or user's chat default when unset.
 */
export function botStartOptions(
  settings: () => LaunchSettings,
  bot: Pick<Bot, 'agent' | 'launch'>,
  background: boolean,
  context: BotStartOptionsContext = {}
): Record<string, string> {
  const resolved = resolveBotModelSeed(settings, bot, context)
  if (!background && resolved.source !== 'group' && resolved.source !== 'bot') {
    return mergedBotOwnOptions(bot.launch, context.botJsonLaunch) ?? {}
  }
  return resolved.options
}
