// The model and options a bot's new conversation starts on.
import type { Bot } from '../../shared/bot-types'
import {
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

export function botEffectiveLaunchOptions(
  settings: LaunchSettings,
  bot: Pick<Bot, 'agent' | 'launch'>
): Record<string, string> {
  return supportedStructuredSeedOptions(
    bot.agent,
    botStartOptions(() => settings, bot, true)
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
  launchOptions: (bot: Pick<Bot, 'agent' | 'launch'>) => Readonly<Record<string, string>>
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
  getRecord: (id: string) => {
    provider: string
    permissionMode?: string
    options?: Readonly<Record<string, string>>
  } | null
} | null

/** A chat started in Auto runs in Ask once its agent or account turns Auto down, as a new one would. */
function reusablePermissionMode(expected: string | undefined, actual: string | undefined): boolean {
  return expected === undefined || actual === expected || (expected === 'auto' && actual === 'ask')
}

export function findReusableEmptyBotChat(
  chats: readonly { chatId: string; empty: boolean }[],
  tabbed: ReadonlySet<string>,
  store: ReusableChatStore,
  bot: Pick<Bot, 'agent' | 'launch' | 'permissionMode'>,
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
        record?.provider === bot.agent &&
        reusablePermissionMode(expectedPermissionMode, record.permissionMode) &&
        botLaunchOptionsMatch(bot.agent, record.options, expected) &&
        reusable(c.chatId)
      )
    })?.chatId ?? null
  )
}

/**
 * Default model and effort for workers spawned by a bot on its own agent, independent of
 * `bot.launch`. When `workerLaunch` sets only `options.effort` without `model`, pairs it with the
 * owner's explicit default model for `bot.agent` on local starts since worker-start requires a
 * model alongside effort; returns undefined when no applicable default exists.
 */
export function botWorkerStartPreferences(
  settings: () => LaunchSettings,
  bot: Pick<Bot, 'agent' | 'workerLaunch'>,
  options: { remote?: boolean } = {}
): { model: string; effort?: string } | undefined {
  const own = botLaunchSeedOptions(bot.workerLaunch)
  const ownModel = own?.model?.trim() || undefined
  const ownEffort = own?.effort?.trim() || undefined
  if (!ownModel && !ownEffort) {
    return undefined
  }
  const model =
    ownModel ??
    (!options.remote
      ? explicitStructuredLaunchSeedOptions(settings(), bot.agent)?.model?.trim() || undefined
      : undefined)
  if (!model) {
    return undefined
  }
  return {
    model,
    ...(ownEffort ? { effort: ownEffort } : {})
  }
}
