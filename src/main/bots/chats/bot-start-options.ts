// The model and options a bot's new conversation starts on.
import { customAcpAgentPermissionModes } from '#shared/acp/custom-acp-agents'
import type { Bot } from '../../../shared/bot-types'
import {
  newChatPermissionMode,
  newChatPermissionModeForSettings,
  type AgentChatPermissionChoice,
  type NewChatPermissionSettings
} from '../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import { botLaunchSeedOptions } from '../../../shared/bots/chats/bot-launch'
import { applyAgentCopyById } from '#shared/agent-launch/catalog/agent-copies'
import {
  explicitStructuredLaunchSeedOptions,
  STRUCTURED_LAUNCH_SEED_OPTION_IDS
} from '../../../shared/native-chat/input/session-options/native-chat-session-option-defaults'
import { unpickedFastModeIsOff } from '../../../shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import { supportedStructuredSeedOptions } from '../../runtime/agent-session/installation/structured-agent-runtime-metadata'

type LaunchSettings = Parameters<typeof explicitStructuredLaunchSeedOptions>[0]

/**
 * The bot's own launch comes first. A conversation the owner opens keeps the chat defaults otherwise.
 * Background work (Look around, tidy-up, an automation's new conversation) never reads the model
 * remembered from the owner's last chat pick: without the bot's own model it takes the owner's
 * explicit default for the agent (Settings > Agents), else the agent's own default. A launch that
 * sets only options keeps them over that default. A bot that runs as an agent copy takes the copy's
 * explicit default instead.
 */
export function botStartOptions(
  settings: () => LaunchSettings,
  bot: Pick<Bot, 'agent' | 'launch' | 'agentCopy'>,
  background: boolean
): Record<string, string> {
  const own = botLaunchSeedOptions(bot.launch)
  if (!background || own?.model) {
    return own ?? {}
  }
  const saved = settings()
  return {
    ...explicitStructuredLaunchSeedOptions(
      saved && applyAgentCopyById(saved, bot.agentCopy ?? undefined),
      bot.agent
    ),
    ...own
  }
}

/** The agent a bot's chat starts, and the saved copy of it the bot runs as. */
export function botSessionAgent(bot: Pick<Bot, 'agent' | 'agentCopy'>) {
  return { agent: bot.agent, ...(bot.agentCopy ? { agentCopy: bot.agentCopy } : {}) }
}

export function botEffectiveLaunchOptions(
  settings: LaunchSettings,
  bot: Pick<Bot, 'agent' | 'launch' | 'agentCopy'>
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
type BotNewChatOptions = {
  launchOptions: (
    bot: Pick<Bot, 'agent' | 'launch' | 'agentCopy'>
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
    agentCopy?: string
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
  bot: Pick<Bot, 'agent' | 'launch' | 'permissionMode' | 'agentCopy'>,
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
        record.agentCopy === (bot.agentCopy ?? undefined) &&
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
