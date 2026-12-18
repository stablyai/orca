// The model and options a bot's new conversation starts on.
import type { Bot } from '../../shared/bot-types'
import { botLaunchSeedOptions } from '../../shared/bots/bot-launch'
import {
  explicitStructuredLaunchSeedOptions,
  STRUCTURED_LAUNCH_SEED_OPTION_IDS
} from '../../shared/native-chat/input/session-options/native-chat-session-option-defaults'
import { unpickedFastModeIsOff } from '../../shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import {
  AGENT_CHAT_PERMISSION_MODE_OPTION_ID,
  newChatPermissionMode
} from '../../shared/agent-launch/permissions/agent-chat-permission-mode'
import { supportedStructuredSeedOptions } from '../runtime/agent-session/installation/structured-agent-runtime-metadata'

type LaunchSettings = Parameters<typeof explicitStructuredLaunchSeedOptions>[0]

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

export function resolveBotSessionOptions(
  settings: () => LaunchSettings,
  bot: Pick<Bot, 'agent' | 'permissionMode' | 'launch'>,
  background: boolean
): { options: Record<string, string>; replaceModelSelection: boolean } {
  const permissionMode = bot.permissionMode && newChatPermissionMode(bot.agent, bot.permissionMode)
  // A model the agent no longer lists still goes through: the agent's own failure names it, as for any chat.
  const saved = botStartOptions(settings, bot, background)
  const launch = supportedStructuredSeedOptions(bot.agent, saved)
  const dropped = Object.keys(saved).filter((key) => !(key in launch))
  if (dropped.length) {
    console.warn(
      `[bots] ${bot.agent} no longer offers ${dropped.join(', ')}; starting without them`
    )
  }
  return {
    options: {
      ...launch,
      ...(permissionMode ? { [AGENT_CHAT_PERMISSION_MODE_OPTION_ID]: permissionMode } : {})
    },
    replaceModelSelection: Boolean(launch.model || background)
  }
}

export function botEffectiveLaunchOptions(
  settings: LaunchSettings,
  bot: Pick<Bot, 'agent' | 'launch'>
): Record<string, string> {
  return supportedStructuredSeedOptions(
    bot.agent,
    botStartOptions(() => settings, bot, true)
  )
}

export function botLaunchOptionsMatch(
  agent: string,
  recordOptions: Readonly<Record<string, string>> | undefined,
  expectedOptions: Readonly<Record<string, string>>
): boolean {
  const saved = supportedStructuredSeedOptions(agent, recordOptions)
  const expected = supportedStructuredSeedOptions(agent, expectedOptions)
  const fastOff = unpickedFastModeIsOff(agent)
  const norm = (opts: Record<string, string>, k: string) =>
    k === 'fastMode' && opts[k] === 'false' && fastOff ? undefined : opts[k]
  return STRUCTURED_LAUNCH_SEED_OPTION_IDS.every((key) => norm(saved, key) === norm(expected, key))
}

type ReusableChatStore = {
  isSessionInBackground?: (sessionId: string) => boolean
  getRecord: (id: string) => { provider: string; options?: Readonly<Record<string, string>> } | null
} | null

export function findReusableEmptyBotChat(
  chats: readonly { chatId: string; empty: boolean }[],
  tabbed: ReadonlySet<string>,
  store: ReusableChatStore,
  bot: Pick<Bot, 'agent' | 'launch'>,
  reusable: (chatId: string) => boolean,
  launchOptions?: (bot: Pick<Bot, 'agent' | 'launch'>) => Readonly<Record<string, string>>
): string | null {
  const expected =
    launchOptions?.(bot) ??
    supportedStructuredSeedOptions(bot.agent, botLaunchSeedOptions(bot.launch))
  return (
    chats.find((c) => {
      const open = tabbed.has(c.chatId) || store?.isSessionInBackground?.(c.chatId) === true
      const record = c.empty && open ? store?.getRecord(c.chatId) : null
      return (
        record?.provider === bot.agent &&
        botLaunchOptionsMatch(bot.agent, record.options, expected) &&
        reusable(c.chatId)
      )
    })?.chatId ?? null
  )
}
