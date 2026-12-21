// The model and options a bot's new conversation starts on.
import type { Bot } from '../../shared/bot-types'
import {
  AGENT_CHAT_PERMISSION_MODE_OPTION_ID,
  newChatPermissionMode,
  newChatPermissionModeForSettings,
  type AgentChatPermissionChoice,
  type NewChatPermissionSettings
} from '../../shared/agent-launch/permissions/agent-chat-permission-mode'
import { botLaunchSeedOptions } from '../../shared/bots/bot-launch'
import {
  explicitStructuredLaunchSeedOptions,
  STRUCTURED_LAUNCH_SEED_OPTION_IDS
} from '../../shared/native-chat/input/session-options/native-chat-session-option-defaults'
import { unpickedFastModeIsOff } from '../../shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import { supportedStructuredSeedOptions } from '../runtime/agent-session/installation/structured-agent-runtime-metadata'

import { botChatMatchesAgentAndProfile } from './bot-hermes-profile'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'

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

export function botEffectiveLaunchOptions(
  settings: LaunchSettings,
  bot: Pick<Bot, 'agent' | 'launch' | 'hermesProfile'>
): Record<string, string> {
  return supportedStructuredSeedOptions(
    bot.agent,
    botStartOptions(() => settings, bot, bot.hermesProfile === undefined)
  )
}

export function botEffectivePermissionMode(
  settings: NewChatPermissionSettings | null,
  bot: Pick<Bot, 'permissionMode'> & { agent: string }
): AgentChatPermissionChoice | undefined {
  return (
    (bot.permissionMode
      ? newChatPermissionMode(bot.agent, bot.permissionMode)
      : newChatPermissionModeForSettings(bot.agent, settings)) ?? undefined
  )
}

/** How a host's new chats start for a bot, its defaults included. */
export type BotNewChatOptions = {
  launchOptions: (
    bot: Pick<Bot, 'agent' | 'launch' | 'hermesProfile'>
  ) => Readonly<Record<string, string>>
  permissionMode: (bot: Pick<Bot, 'agent' | 'permissionMode'>) => string | undefined
}

export function botNewChatOptions(
  settings: () => LaunchSettings & NewChatPermissionSettings
): BotNewChatOptions {
  return {
    launchOptions: (bot) => botEffectiveLaunchOptions(settings(), bot),
    permissionMode: (bot) => botEffectivePermissionMode(settings(), bot)
  }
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
  getRecord: (
    id: string
  ) => Pick<AgentSessionRecord, 'provider' | 'accountHome' | 'options' | 'permissionMode'> | null
} | null

/** A chat started in Auto runs in Ask once its agent or account turns Auto down, as a new one would. */
function reusablePermissionMode(expected: string | undefined, actual: string | undefined): boolean {
  return expected === undefined || actual === expected || (expected === 'auto' && actual === 'ask')
}

export function findReusableEmptyBotChat(
  chats: readonly { chatId: string; empty: boolean }[],
  tabbed: ReadonlySet<string>,
  store: ReusableChatStore,
  bot: Pick<Bot, 'agent' | 'launch' | 'permissionMode' | 'hermesProfile'>,
  reusable: (chatId: string) => boolean,
  { launchOptions, permissionMode }: BotNewChatOptions
): string | null {
  const expected = launchOptions(bot)
  const expectedPermissionMode = permissionMode(bot)
  return (
    chats.find((c) => {
      const open = tabbed.has(c.chatId) || store?.isSessionInBackground?.(c.chatId) === true
      const record = c.empty && open ? store?.getRecord(c.chatId) : null
      return (
        record &&
        botChatMatchesAgentAndProfile(bot, record) &&
        reusablePermissionMode(expectedPermissionMode, record.permissionMode) &&
        botLaunchOptionsMatch(bot.agent, record.options, expected) &&
        reusable(c.chatId)
      )
    })?.chatId ?? null
  )
}
