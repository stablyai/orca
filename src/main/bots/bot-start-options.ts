// The model and options a bot's new conversation starts on.
import type { Bot } from '../../shared/bot-types'
import { botLaunchSeedOptions } from '../../shared/bots/bot-launch'
import {
  explicitStructuredLaunchSeedOptions,
  STRUCTURED_LAUNCH_SEED_OPTION_IDS
} from '../../shared/native-chat/input/session-options/native-chat-session-option-defaults'
import { supportedStructuredSeedOptions } from '../runtime/agent-session/installation/structured-agent-runtime-metadata'

export type BotLaunchSettings = Parameters<typeof explicitStructuredLaunchSeedOptions>[0]

/**
 * The bot's own launch comes first. A conversation the owner opens keeps the chat defaults otherwise.
 * Background work (Look around, tidy-up, an automation's new conversation) never reads the model
 * remembered from the owner's last chat pick: without the bot's own model it takes the owner's
 * explicit default for the agent (Settings > Agents), else the agent's own default. A launch that
 * sets only options keeps them over that default.
 */
export function botStartOptions(
  settings: () => BotLaunchSettings,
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

/**
 * The options a new chat from these settings actually starts on: the agent's default selection with
 * the bot's own launch over it, without the permission default. A chat created on the defaults stores
 * them, so reusing an empty chat must compare against these rather than the bot's seed alone.
 */
export function botChatLaunchDefaults(
  settings: () => BotLaunchSettings,
  bot: Pick<Bot, 'agent' | 'launch'>
): Record<string, string> {
  // The create path drops keys this agent does not register (a Codex-only serviceTier on a Claude
  // bot, say); the stored chat never holds them, so the comparison must not either.
  const own = supportedStructuredSeedOptions(bot.agent, botLaunchSeedOptions(bot.launch))
  if (own.model) {
    return own
  }
  let defaults: Record<string, string> | undefined
  try {
    defaults = explicitStructuredLaunchSeedOptions(settings(), bot.agent)
  } catch {
    // Reuse is a convenience: a host without settings keeps the bot's own seed as the whole match.
    defaults = undefined
  }
  return supportedStructuredSeedOptions(bot.agent, { ...defaults, ...own })
}

export function supportedBotLaunchKeys(provider: string): string[] {
  return Object.keys(
    supportedStructuredSeedOptions(
      provider,
      Object.fromEntries(STRUCTURED_LAUNCH_SEED_OPTION_IDS.map((key) => [key, '']))
    )
  )
}
