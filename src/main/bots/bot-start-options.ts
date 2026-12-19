// The model and options a bot's new conversation starts on.
import type { Bot, BotAgent } from '../../shared/bot-types'
import { botLaunchFromChoices, botLaunchSeedOptions } from '../../shared/bots/bot-launch'
import {
  explicitStructuredLaunchSeedOptions,
  STRUCTURED_LAUNCH_SEED_OPTION_IDS
} from '../../shared/native-chat/input/session-options/native-chat-session-option-defaults'
import {
  confirmsListedEffortAtSend,
  unpickedFastModeIsOff
} from '../../shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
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

/** Inherited picks win, but only the same agent and explicitly named model share launch defaults. */
export function inheritedHomeLaunch(
  bot: Bot,
  agent: BotAgent,
  options: Readonly<Record<string, string>> | undefined
) {
  const launch = botLaunchFromChoices({ options })
  if (!launch) {
    return undefined
  }
  // Fall back to the same agent's pin without copying options from an unknown model.
  if (launch.model === undefined && agent === bot.agent && bot.launch?.model) {
    return undefined
  }
  const compatibleDefaults =
    agent === bot.agent && launch.model !== undefined && launch.model === bot.launch?.model
      ? bot.launch?.options
      : undefined
  const {
    fastMode: _defaultFast,
    serviceTier: _defaultTier,
    ...otherDefaults
  } = compatibleDefaults ?? {}
  const { effort, ...inherited } = launch.options ?? {}
  return botLaunchFromChoices({
    model: launch.model,
    options: {
      // For Claude and Codex, no speed pick must not start using a bot-pinned Fast or tier.
      ...(unpickedFastModeIsOff(agent) ? otherDefaults : compatibleDefaults),
      ...inherited,
      // These models confirm effort only on send; an inherited pick can otherwise make reset
      // repeat the same failure. A separately configured bot default keeps its existing behavior.
      ...(effort !== undefined && !confirmsListedEffortAtSend(agent) ? { effort } : {})
    }
  })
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
