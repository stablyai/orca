// The model and options a bot's new conversation starts on.
import { customAcpAgentPermissionModes } from '#shared/acp/custom-acp-agents'
import type { Bot, BotAgent } from '../../../shared/bot-types'
import { botOnSetup } from '../../../shared/bots/settings/bot-agent-setup'
import {
  botLaunchFromChoices,
  botLaunchSeedOptions,
  type BotLaunch
} from '../../../shared/bots/chats/bot-launch'
import {
  newChatPermissionMode,
  newChatPermissionModeForSettings,
  type AgentChatPermissionChoice,
  type NewChatPermissionSettings
} from '../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import {
  explicitStructuredLaunchSeedOptions,
  STRUCTURED_LAUNCH_SEED_OPTION_IDS
} from '../../../shared/native-chat/input/session-options/native-chat-session-option-defaults'
import { unpickedFastModeIsOff } from '../../../shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import { supportedStructuredSeedOptions } from '../../runtime/agent-session/installation/structured-agent-runtime-metadata'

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
  const customConfig = settings?.customAcpAgents?.find((entry) => entry.id === bot.agent)
  const declaredModes = customConfig ? customAcpAgentPermissionModes(customConfig) : undefined
  return (
    (bot.permissionMode
      ? newChatPermissionMode(bot.agent, bot.permissionMode, declaredModes)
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
    opts[k] === 'false' && (k === 'ultracode' || (k === 'fastMode' && fastOff))
      ? undefined
      : opts[k]
  return STRUCTURED_LAUNCH_SEED_OPTION_IDS.every((key) => norm(saved, key) === norm(expected, key))
}

export type ReusableBotChatOptions = BotNewChatOptions & {
  /** Whether Orca itself lowered this chat's refused Auto to Ask. */
  fellBackToAsk: (chatId: string) => boolean
}

type ReusableChatStore = {
  isSessionInBackground?: (sessionId: string) => boolean
  getRecord: (id: string) => {
    provider: string
    permissionMode?: string
    options?: Readonly<Record<string, string>>
    stagedTargetSelection?: { agent: string }
  } | null
} | null

/** A chat started in Auto runs in Ask once its agent or account turns Auto down, as a new one would. */
function reusablePermissionMode(
  expected: string | undefined,
  actual: string | undefined,
  fellBackToAsk: () => boolean
): boolean {
  return (
    expected === undefined ||
    actual === expected ||
    (expected === 'auto' && actual === 'ask' && fellBackToAsk())
  )
}

export function findReusableEmptyBotChat(
  chats: readonly { chatId: string; empty: boolean }[],
  tabbed: ReadonlySet<string>,
  store: ReusableChatStore,
  bot: Pick<Bot, 'agent' | 'launch' | 'permissionMode'>,
  reusable: (chatId: string, newChatId?: string) => boolean,
  { launchOptions, permissionMode, fellBackToAsk }: ReusableBotChatOptions,
  newChatId?: string
): string | null {
  // A retry keeps its reserved chat even if the bot defaults or its staged agent changed.
  const expected = newChatId ? null : launchOptions(bot)
  const expectedPermissionMode = permissionMode(bot)
  return (
    chats.find((c) => {
      const open = tabbed.has(c.chatId) || store?.isSessionInBackground?.(c.chatId) === true
      const record = c.empty && open ? store?.getRecord(c.chatId) : null
      return (
        record?.provider === bot.agent &&
        reusablePermissionMode(expectedPermissionMode, record.permissionMode, () =>
          fellBackToAsk(c.chatId)
        ) &&
        // A staged pick moves the chat to another agent on its first message.
        (expected === null ||
          (!record.stagedTargetSelection &&
            botLaunchOptionsMatch(bot.agent, record.options, expected))) &&
        reusable(c.chatId, newChatId)
      )
    })?.chatId ?? null
  )
}
