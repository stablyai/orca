// The model and options a bot's new conversation starts on.
import {
  AGENT_CHAT_PERMISSION_MODE_OPTION_ID,
  newChatPermissionMode
} from '../../shared/agent-launch/permissions/agent-chat-permission-mode'
import { supportedStructuredSeedOptions } from '../runtime/agent-session/installation/structured-agent-runtime-metadata'
import type { Bot } from '../../shared/bot-types'
import { botLaunchSeedOptions } from '../../shared/bots/bot-launch'
import { explicitStructuredLaunchSeedOptions } from '../../shared/native-chat/input/session-options/native-chat-session-option-defaults'

type LaunchSettings = Parameters<typeof explicitStructuredLaunchSeedOptions>[0]

/**
 * The bot's own launch comes first. A conversation the owner opens keeps the chat defaults otherwise.
 * Background work (Look around, tidy-up, an automation's new conversation) never reads the model
 * remembered from the owner's last chat pick: without the bot's own model it takes the owner's
 * explicit default for the agent (Settings > Agents), else the agent's own default. A launch that
 * sets only options keeps them over that default.
 */
function botStartOptions(
  settings: () => LaunchSettings,
  bot: Pick<Bot, 'agent' | 'launch'>,
  useBackgroundDefault: boolean
): Record<string, string> {
  const own = botLaunchSeedOptions(bot.launch)
  if (!useBackgroundDefault || own?.model) {
    return own ?? {}
  }
  return {
    ...explicitStructuredLaunchSeedOptions(settings(), bot.agent),
    ...own
  }
}

export function botSessionStartOptions(
  settings: () => LaunchSettings,
  bot: Bot,
  { background, profilePinned }: { background: boolean; profilePinned: boolean }
) {
  const saved = botStartOptions(settings, bot, background && !profilePinned)
  const launch = supportedStructuredSeedOptions(bot.agent, saved)
  const dropped = Object.keys(saved).filter((key) => !(key in launch))
  if (dropped.length) {
    console.warn(
      `[bots] ${bot.agent} no longer offers ${dropped.join(', ')}; starting without them`
    )
  }
  const permissionMode = bot.permissionMode && newChatPermissionMode(bot.agent, bot.permissionMode)
  const options = {
    ...launch,
    ...(permissionMode ? { [AGENT_CHAT_PERMISSION_MODE_OPTION_ID]: permissionMode } : {})
  }
  // The owner's last chat pick must not override background work or an explicit profile.
  const replaceModel = Boolean(launch.model || background || profilePinned)
  return {
    ...(replaceModel ? { optionsMode: 'replace-model-selection' as const } : {}),
    ...(replaceModel || Object.keys(options).length ? { options } : {})
  }
}
