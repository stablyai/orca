import type { ExecutionHostId } from '../../shared/execution-host/execution-host'
import type { SessionOptionValue } from '../../shared/native-chat/input/native-chat-session-options'
import { readWorkspaceLaunchBot } from './bot-workspace-place'
import type { Bot } from '../../shared/bot-types'
import { botLaunchSeedOptions } from '../../shared/bots/bot-launch'

/** Bot launch beats the host seed. Only the caller's action input can win over the Bot. */
export function codexBotLaunchOptions(
  bot: Pick<Bot, 'agent' | 'launch'> | undefined,
  seed: Readonly<Record<string, string>> | undefined,
  explicit: Readonly<Record<string, string>> | undefined
): Readonly<Record<string, string>> | undefined {
  const launch = bot?.agent === 'codex' ? botLaunchSeedOptions(bot.launch) : undefined
  if (!launch) {
    return seed
  }
  const result = { ...seed }
  for (const key of ['model', 'effort', 'serviceTier'] as const) {
    const value = explicit?.[key] ?? launch[key]
    if (value !== undefined) {
      result[key] = value
    }
  }
  if (explicit?.fastMode !== undefined && explicit.serviceTier === undefined) {
    delete result.serviceTier
  }
  return result
}

export type WorkspaceCodexLaunchDefaults = {
  botLaunchDefaults?: true
  seedOptions?: Readonly<Record<string, string>>
}

export function withWorkspaceCodexLaunch<T extends { supported: boolean }>(
  support: T,
  agent: string,
  store: Parameters<typeof readWorkspaceLaunchBot>[0],
  location: { workspaceId: string; executionHostId: ExecutionHostId },
  readHostSeed: () => Readonly<Record<string, string>> | undefined
): T & WorkspaceCodexLaunchDefaults {
  if (!support.supported || agent !== 'codex') {
    return support
  }
  const bot = readWorkspaceLaunchBot(store, location.workspaceId, location.executionHostId)
  return bot?.agent === 'codex'
    ? {
        ...support,
        botLaunchDefaults: true,
        seedOptions: codexBotLaunchOptions(bot, readHostSeed(), undefined)
      }
    : support
}

export function codexBotTerminalLaunchOptions(
  bot: Pick<Bot, 'agent' | 'launch'> | undefined,
  requested: Readonly<Record<string, SessionOptionValue>> | undefined
): Readonly<Record<string, SessionOptionValue>> | undefined {
  const explicit =
    requested &&
    Object.fromEntries(Object.entries(requested).map(([key, value]) => [key, String(value)]))
  const inherited = codexBotLaunchOptions(bot, undefined, explicit)
  return inherited ? { ...requested, ...inherited } : requested
}
