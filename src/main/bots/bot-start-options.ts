// The model and options a bot's new conversation starts on.
import type { Bot } from '../../shared/bot-types'
import {
  AGENT_CHAT_PERMISSION_MODE_OPTION_ID,
  newChatPermissionMode,
  newChatPermissionModeForSettings,
  type NewChatPermissionSettings
} from '../../shared/agent-launch/permissions/agent-chat-permission-mode'
import { botLaunchSeedOptions } from '../../shared/bots/bot-launch'
import { folderIdOfSelector } from '../../shared/workspace/identity/workspace-scope'
import {
  explicitStructuredLaunchSeedOptions,
  STRUCTURED_LAUNCH_SEED_OPTION_IDS,
  structuredLaunchSeedOptions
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
  settings: NewChatPermissionSettings | null | undefined,
  bot: Pick<Bot, 'agent' | 'permissionMode'>
): string | undefined {
  return (
    (bot.permissionMode
      ? newChatPermissionMode(bot.agent, bot.permissionMode)
      : newChatPermissionModeForSettings(bot.agent, settings)) ?? undefined
  )
}

/** Seed a bot's pinned permissionMode when creating a chat directly in its home folder workspace. */
export function withBotHomePermissionSeedOptions(
  bots: readonly Pick<Bot, 'folderWorkspaceId' | 'permissionMode'>[],
  worktree: string | undefined,
  agent: string,
  options: Record<string, string> | undefined
): Record<string, string> | undefined {
  const folderId = worktree ? folderIdOfSelector(worktree) : undefined
  const bot = folderId ? bots.find((entry) => entry.folderWorkspaceId === folderId) : undefined
  const mode = bot?.permissionMode ? newChatPermissionMode(agent, bot.permissionMode) : null
  return mode ? { ...options, [AGENT_CHAT_PERMISSION_MODE_OPTION_ID]: mode } : options
}

/** Resolve new-chat seed options for a workspace, applying a bot home's pinned permissionMode unless resuming. */
export function resolveWorktreeLaunchSeedOptions(
  store: {
    getSettings: () => Parameters<typeof structuredLaunchSeedOptions>[0]
    getBots?: () => readonly Pick<Bot, 'folderWorkspaceId' | 'permissionMode'>[]
  },
  agent: string,
  source: 'chat' | 'configured',
  worktree?: string,
  resuming = false
): Record<string, string> | undefined {
  const settings = store.getSettings()
  const base = structuredLaunchSeedOptions(
    resuming ? { ...settings, agentLaunchChoices: undefined } : settings,
    agent,
    source
  )
  return resuming
    ? base
    : withBotHomePermissionSeedOptions(store.getBots?.() ?? [], worktree, agent, base)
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

export function findReusableEmptyBotChat(
  chats: readonly { chatId: string; empty: boolean }[],
  tabbed: ReadonlySet<string>,
  store: ReusableChatStore,
  bot: Pick<Bot, 'agent' | 'launch' | 'permissionMode'>,
  reusable: (chatId: string) => boolean,
  launchOptions?: (bot: Pick<Bot, 'agent' | 'launch'>) => Readonly<Record<string, string>>,
  permissionMode?: (bot: Pick<Bot, 'agent' | 'permissionMode'>) => string | undefined
): string | null {
  const expected =
    launchOptions?.(bot) ??
    supportedStructuredSeedOptions(bot.agent, botLaunchSeedOptions(bot.launch))
  const expectedPermissionMode =
    permissionMode?.(bot) ??
    (bot.permissionMode
      ? (newChatPermissionMode(bot.agent, bot.permissionMode) ?? undefined)
      : undefined)
  return (
    chats.find((c) => {
      const open = tabbed.has(c.chatId) || store?.isSessionInBackground?.(c.chatId) === true
      const record = c.empty && open ? store?.getRecord(c.chatId) : null
      return (
        record?.provider === bot.agent &&
        (expectedPermissionMode === undefined ||
          record.permissionMode === expectedPermissionMode) &&
        botLaunchOptionsMatch(bot.agent, record.options, expected) &&
        reusable(c.chatId)
      )
    })?.chatId ?? null
  )
}
