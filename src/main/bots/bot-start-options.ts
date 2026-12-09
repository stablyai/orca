// The model and options a bot's new conversation starts on.
import type { Bot, BotAgent } from '../../shared/bot-types'
import { botOnSetup } from '../../shared/bots/bot-agent-setup'
import {
  botLaunchFromChoices,
  botLaunchSeedOptions,
  type BotLaunch
} from '../../shared/bots/bot-launch'
import { explicitStructuredLaunchSeedOptions } from '../../shared/native-chat/input/session-options/native-chat-session-option-defaults'

type LaunchSettings = Parameters<typeof explicitStructuredLaunchSeedOptions>[0]

/** Resolves effective launch choices for a single bot chat with optional agent/model/effort overrides. */
export function resolveBotSessionLaunchOverride(
  bot: Pick<Bot, 'agent' | 'launch'>,
  input: { agent?: BotAgent; model?: string; effort?: string }
): BotLaunch | undefined {
  if (input.agent && input.agent !== bot.agent) {
    return botLaunchFromChoices({
      ...(input.model ? { model: input.model } : {}),
      ...(input.effort ? { options: { effort: input.effort } } : {})
    })
  }
  if (!input.model && !input.effort) {
    return bot.launch
  }
  const modelChanged = input.model !== undefined && input.model !== bot.launch?.model
  const options: Record<string, string> = modelChanged ? {} : { ...bot.launch?.options }
  if (input.effort !== undefined) {
    options.effort = input.effort
  }
  const effectiveModel = input.model ?? bot.launch?.model
  return botLaunchFromChoices({
    ...(effectiveModel ? { model: effectiveModel } : {}),
    options
  })
}

/** The bot as one new chat sees it: its agent and launch, with a picked agent/model/effort applied. */
export function botForSessionStart(
  bot: Bot,
  input: { agent?: BotAgent; model?: string; effort?: string }
): Bot {
  const agent = input.agent ?? bot.agent
  const launch = resolveBotSessionLaunchOverride(bot, input)
  return agent === bot.agent && launch === bot.launch
    ? bot
    : botOnSetup(bot, { agent, ...(launch ? { launch } : {}) })
}

/**
 * The bot's own launch comes first. A conversation the owner opens keeps the chat defaults otherwise.
 * Background work (Look around, tidy-up, an automation's new conversation) never reads the model
 * remembered from the owner's last chat pick: without the bot's own model it takes the owner's
 * explicit default for the agent (Settings > Agents), else the agent's own default. A launch that
 * sets only options keeps them over that default.
 */
export function botStartOptions(
  settings: () => LaunchSettings,
  bot: Pick<Bot, 'agent' | 'launch'>,
  background: boolean
): Record<string, string> {
  const own = botLaunchSeedOptions(bot.launch)
  if (!background || own?.model) {
    return own ?? {}
  }
  return {
    ...explicitStructuredLaunchSeedOptions(settings(), bot.agent),
    ...own
  }
}
