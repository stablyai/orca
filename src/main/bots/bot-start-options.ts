// The model and options a bot's new conversation starts on.
import {
  AGENT_CHAT_PERMISSION_MODE_OPTION_ID,
  newChatPermissionMode
} from '../../shared/agent-launch/permissions/agent-chat-permission-mode'
import {
  isBotNativeChatAgent,
  type Bot,
  type BotAgent,
  type BotNativeChatAgent
} from '../../shared/bot-types'
import { botOnSetup } from '../../shared/bots/bot-agent-setup'
import { botLaunchSeedOptions } from '../../shared/bots/bot-launch'
import { explicitStructuredLaunchSeedOptions } from '../../shared/native-chat/input/session-options/native-chat-session-option-defaults'
import { supportedStructuredSeedOptions } from '../runtime/agent-session/installation/structured-agent-runtime-metadata'

type LaunchSettings = Parameters<typeof explicitStructuredLaunchSeedOptions>[0]

/** Bot launch overrides win; background runs ignore sticky chat model picks and fall back to
 *  explicit Settings > Agents defaults before agent defaults. */
export function botStartOptions(
  settings: () => LaunchSettings,
  bot: Pick<Bot, 'agent' | 'launch'>,
  background: boolean
): Record<string, string> {
  const own = botLaunchSeedOptions(bot.launch)
  if (!background || own?.model || !isBotNativeChatAgent(bot.agent)) {
    return own ?? {}
  }
  return {
    ...explicitStructuredLaunchSeedOptions(settings(), bot.agent),
    ...own
  }
}

export function resolveBotSessionLaunchOptions(
  settings: () => LaunchSettings,
  bot: Pick<Bot, 'launch' | 'permissionMode'> & { agent: BotNativeChatAgent },
  background: boolean
): { launch: Record<string, string>; options: Record<string, string> } {
  const permissionMode = bot.permissionMode && newChatPermissionMode(bot.agent, bot.permissionMode)
  const saved = botStartOptions(settings, bot, background)
  const launch = supportedStructuredSeedOptions(bot.agent, saved)
  const dropped = Object.keys(saved).filter((key) => !(key in launch))
  if (dropped.length) {
    console.warn(
      `[bots] ${bot.agent} no longer offers ${dropped.join(', ')}; starting without them`
    )
  }
  return {
    launch,
    options: {
      ...launch,
      ...(permissionMode ? { [AGENT_CHAT_PERMISSION_MODE_OPTION_ID]: permissionMode } : {})
    }
  }
}

/** Another agent starts on its own defaults, since the bot's saved launch belongs to its agent. */
export function botOnAgent(bot: Bot, agent: BotAgent | undefined): Bot {
  return agent && agent !== bot.agent ? botOnSetup(bot, { agent }) : bot
}
