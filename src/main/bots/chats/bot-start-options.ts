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
import {
  explicitStructuredLaunchSeedOptions,
  STRUCTURED_LAUNCH_SEED_OPTION_IDS
} from '#shared/native-chat/input/session-options/native-chat-session-option-defaults'
import { unpickedFastModeIsOff } from '#shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import { supportedStructuredSeedOptions } from '../../runtime/agent-session/installation/structured-agent-runtime-metadata'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'

/** Chats an `alwaysNew` start opened for a caller that sends next: kept out of empty-chat reuse
 *  while still empty, so a plain New Chat cannot adopt the conversation a caller is about to write
 *  its first message into. In memory only, so a host restart releases the claim. */
const claimedNewChats = new Map<string, { botId: string; state: 'starting' | 'started' }>()

/** Whether a chat is empty right now, by the same fields `botChatRecordEmpty` reads.
 *  Null when the host has no record of it, undefined while there is no host to ask. */
export function currentBotChatEmpty(chatId: string): boolean | null | undefined {
  const host = getStructuredAgentSessionHost()
  if (!host) {
    return undefined
  }
  const record = host.deps.store.getConversation(chatId)
  if (!record) {
    return null
  }
  return (
    !record.lastTurn &&
    record.providerHandleChain.length === 0 &&
    !record.conversationName &&
    !record.forkedFrom
  )
}

/** Runs a chat's start, claiming the chat from before it exists when `alwaysNew`. A failed start
 *  drops its claim: no caller holds that chat, so a plain start may reuse it. */
export async function claimingNewBotChat(
  botId: string,
  sessionId: string,
  alwaysNew: boolean | undefined,
  start: () => Promise<void>
): Promise<string> {
  if (alwaysNew !== true) {
    await start()
    return sessionId
  }
  // Only `alwaysNew` starts prune, and only their own bot's claims, so other starts never pay for them.
  // A chat that is still empty is never pruned, nor one whose record is still being created.
  for (const [claimedId, { botId: claimedBotId, state }] of claimedNewChats) {
    if (claimedBotId !== botId) {
      continue
    }
    const empty = currentBotChatEmpty(claimedId)
    if (empty === false || (empty === null && state === 'started')) {
      claimedNewChats.delete(claimedId)
    }
  }
  claimedNewChats.set(sessionId, { botId, state: 'starting' })
  try {
    await start()
  } catch (error) {
    claimedNewChats.delete(sessionId)
    throw error
  }
  claimedNewChats.set(sessionId, { botId, state: 'started' })
  return sessionId
}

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

/** The start options the agent still offers; the ones it dropped are logged and left out. */
export function offeredBotStartOptions(
  ...[settings, bot, background]: Parameters<typeof botStartOptions>
): Record<string, string> {
  const saved = botStartOptions(settings, bot, background)
  const launch = supportedStructuredSeedOptions(bot.agent, saved)
  const dropped = Object.keys(saved).filter((key) => !(key in launch))
  if (dropped.length) {
    console.warn(
      `[bots] ${bot.agent} no longer offers ${dropped.join(', ')}; starting without them`
    )
  }
  return launch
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
  for (const chat of chats) {
    if (!chat.empty) {
      claimedNewChats.delete(chat.chatId)
    }
  }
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
        !claimedNewChats.has(c.chatId) &&
        // The chat list was read before the tab lookup awaited, so a first turn may have landed since.
        currentBotChatEmpty(c.chatId) !== false &&
        reusable(c.chatId, newChatId)
      )
    })?.chatId ?? null
  )
}
