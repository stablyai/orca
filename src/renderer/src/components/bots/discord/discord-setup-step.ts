import type { BotDiscordView } from '@/lib/bot-discord-state'
import type { ConnectorConnectView } from '@/lib/connector-connect-state'
import {
  botDiscordServers,
  botLinearWorkspaces,
  type Bot,
  type BotDiscordServer
} from '../../../../../shared/bot-types'
import {
  BOT_DISCORD_OFF,
  type ConnectorDiscordGuild,
  type ConnectorDiscordState,
  type ConnectorDiscordUser
} from '../../../../../shared/connector-bot-discord-contract'
import { CONNECTOR_CLIENT_LIMITS } from '../../../../../shared/connectors/connector-cloud-contract'

export type BotDiscordSetupStep =
  | { kind: 'checking' }
  | { kind: 'failed'; code: string }
  | { kind: 'cap'; used: number; limit: number }
  | { kind: 'waiting-link' }
  | { kind: 'link'; state: ConnectorDiscordState; error: string | null }
  | {
      kind: 'install'
      state: ConnectorDiscordState
      account: ConnectorDiscordUser
      error: string | null
    }
  | { kind: 'done'; server: BotDiscordServer; account: ConnectorDiscordUser | null }

/** Counts non-Slack sharedAppWorkspaces against the 8-workspace limit (including Discord's DM row). */
export function discordWorkspaceCapInfo(
  bot: Pick<Bot, 'linear' | 'linearWorkspaces' | 'github' | 'discordServers'>,
  activeGitHubInstallations = 0
) {
  const limit = CONNECTOR_CLIENT_LIMITS.maxBotWorkspaces
  const n = botDiscordServers(bot).length
  const used =
    botLinearWorkspaces(bot).length +
    (n > 0 ? n + 1 : 0) +
    (bot.github ? activeGitHubInstallations : 0)
  const needed = n === 0 ? 2 : 1
  return { used, needed, limit, atCap: used + needed > limit }
}

export function withDiscordServer(
  servers: readonly BotDiscordServer[],
  server: BotDiscordServer
): BotDiscordServer[] {
  const clean = { guildId: server.guildId, guildName: server.guildName }
  return servers.some((e) => e.guildId === server.guildId)
    ? servers.map((e) => (e.guildId === server.guildId ? { ...e, ...clean } : e))
    : [...servers, clean]
}

/** True when another agent on this account answers in `guildId`, so mentioning this one needs its handle. */
export function discordNeedsHandle(
  bot: Pick<Bot, 'id' | 'hostId'>,
  accountBots: readonly Bot[],
  guildId: string,
  guildDefaultBotId: string | null = null
): boolean {
  if (guildDefaultBotId && guildDefaultBotId !== bot.id) {
    return true
  }
  return accountBots.some(
    (other) =>
      !(other.id === bot.id && other.hostId === bot.hostId) &&
      botDiscordServers(other).some((entry) => entry.guildId === guildId)
  )
}

/**
 * `known` never attaches by itself. `offered` connected after the pending invite while setup was closed;
 * the cloud does not say whose invite a server came from, so the user picks.
 */
export function discordInstallBaseline(
  bot: Pick<Bot, 'discordServers'>,
  guilds: readonly ConnectorDiscordGuild[],
  pending: { readonly baselineGuildIds: ReadonlySet<string> } | null,
  hostBots: readonly Pick<Bot, 'discordServers'>[]
): { known: ReadonlySet<string>; offered: ReadonlySet<string> } {
  const connected = guilds.filter((e) => e.installed && e.joined).map((e) => e.guildId)
  const before = new Set([
    ...botDiscordServers(bot).map((e) => e.guildId),
    ...(pending
      ? [
          ...pending.baselineGuildIds,
          ...hostBots.flatMap((entry) => botDiscordServers(entry).map((e) => e.guildId))
        ]
      : connected)
  ])
  return {
    known: new Set([...before, ...connected]),
    offered: new Set(connected.filter((guildId) => !before.has(guildId)))
  }
}

export function offeredDiscordGuilds(
  bot: Pick<Bot, 'discordServers'>,
  guilds: readonly ConnectorDiscordGuild[],
  offeredGuildIds: ReadonlySet<string>
): ConnectorDiscordGuild[] {
  const own = new Set(botDiscordServers(bot).map((e) => e.guildId))
  return guilds.filter(
    (e) => e.installed && e.joined && offeredGuildIds.has(e.guildId) && !own.has(e.guildId)
  )
}

export function findNewlyConnectedDiscordGuild(
  guilds: readonly ConnectorDiscordGuild[],
  knownGuildIds: ReadonlySet<string>,
  targetGuildId?: string
): ConnectorDiscordGuild | null {
  if (targetGuildId) {
    return guilds.find((e) => e.guildId === targetGuildId && e.installed && e.joined) ?? null
  }
  return (
    guilds
      .filter((e) => e.installed && e.joined && !knownGuildIds.has(e.guildId))
      .sort((a, b) => (b.connectedAt ?? 0) - (a.connectedAt ?? 0))[0] ?? null
  )
}

export function botDiscordSetupStep(
  view: BotDiscordView,
  connect: ConnectorConnectView,
  opts: {
    doneServer: BotDiscordServer | null
    atCap: boolean
    usedWorkspaces: number
    repairGuildId?: string
  }
): BotDiscordSetupStep {
  if (opts.doneServer) {
    return {
      kind: 'done',
      server: opts.doneServer,
      account: view.status === 'ready' ? (view.discord.accounts[0] ?? null) : null
    }
  }
  if (connect.status === 'waiting') {
    return { kind: 'waiting-link' }
  }
  if (view.status !== 'ready') {
    return view.status === 'loading'
      ? { kind: 'checking' }
      : { kind: 'failed', code: view.status === 'off' ? BOT_DISCORD_OFF : view.error }
  }
  if (!view.discord.allowed) {
    return { kind: 'failed', code: 'discord_not_allowed' }
  }
  if (!opts.repairGuildId && opts.atCap) {
    return {
      kind: 'cap',
      used: opts.usedWorkspaces,
      limit: CONNECTOR_CLIENT_LIMITS.maxBotWorkspaces
    }
  }
  const account = view.discord.accounts[0]
  const error = connect.status === 'failed' ? connect.error : null
  return account
    ? { kind: 'install', state: view.discord, account, error }
    : { kind: 'link', state: view.discord, error }
}
