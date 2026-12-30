// Each host account's Discord links and servers as Orca Cloud reports them, read on demand and
// shared by every Discord surface for that host (createConnectorHostState).
import { useEffect, useState } from 'react'
import {
  BOT_DISCORD_OFF,
  type ConnectorDiscordState
} from '../../../shared/connector-bot-discord-contract'
import { BOT_SLACK_DESKTOP_ERRORS } from '../../../shared/connector-bot-slack-contract'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import { botDiscordServers, type Bot } from '../../../shared/bot-types'
import { botsExpect } from './bot-catalog-snapshot'
import { botDiscordCalls } from './bot-connector-host-calls'
import { connectorReturnUrl } from './browser-return-watch'
import {
  type ConnectorAwait,
  type ConnectorWait,
  createConnectorHostState
} from './connector-host-state'
import { hostConnectorAccount } from './signed-in-orca-account'

/** `off`: the cloud has Discord off (404), so Discord surfaces stay hidden. */
export type BotDiscordView =
  | { status: 'loading' }
  | { status: 'off' }
  | { status: 'ready'; discord: ConnectorDiscordState }
  | { status: 'failed'; error: string }

export type DiscordAwait = ConnectorAwait
export type DiscordWait = ConnectorWait
let lastCallbackOriginUrl: string | null = null

/** Extracts the connector callback URL from a Discord authorize URL so browser returns refresh faster. */
export function rememberDiscordInstallReturnUrl(authorizeUrl: string): void {
  try {
    const redirectUri = new URL(authorizeUrl).searchParams.get('redirect_uri')
    if (redirectUri) {
      lastCallbackOriginUrl = connectorReturnUrl('discord', redirectUri)
    }
  } catch {
    // Ignore malformed URLs; focus listeners still trigger refreshes.
  }
}

async function askDiscord(hostId: ExecutionHostId): Promise<BotDiscordView> {
  try {
    const result = await botDiscordCalls(hostId).state()
    return result.ok
      ? { status: 'ready', discord: result.value }
      : result.error === BOT_DISCORD_OFF
        ? { status: 'off' }
        : { status: 'failed', error: result.error }
  } catch {
    return { status: 'failed', error: BOT_SLACK_DESKTOP_ERRORS.failed }
  }
}

/** What a linked account or a server install/join changes. */
function linkShape(current: BotDiscordView): string | null {
  if (current.status !== 'ready') {
    return null
  }
  const { accounts, guilds } = current.discord
  return JSON.stringify([
    accounts.map((account) => account.userId),
    guilds.map(({ guildId, installed, joined }) => [guildId, installed, joined])
  ])
}

const discord = createConnectorHostState<BotDiscordView>({
  loading: { status: 'loading' },
  ask: askDiscord,
  connector: 'discord',
  // Done once linked, with Orca in every server a bot answers in.
  setupOf: (view, hostId) => {
    if (view.status !== 'ready') {
      return view.status === 'off' ? 'done' : 'unfinished'
    }
    const { accounts, guilds } = view.discord
    const joined = new Set(guilds.map(({ guildId }) => guildId))
    if (
      guilds.some((guild) => !guild.installed || !guild.joined) ||
      botsExpect(hostId, (bot) =>
        botDiscordServers(bot).some(({ guildId }) => !joined.has(guildId))
      )
    ) {
      return 'unfinished'
    }
    return accounts.length > 0 && guilds.length > 0
      ? 'done'
      : accounts.length + guilds.length > 0
        ? 'unfinished'
        : 'none'
  },
  shape: linkShape,
  followBotsSettings: () => true,
  returnUrl: () => lastCallbackOriginUrl
})

const PENDING_INSTALL_REOPEN_GRACE_MS = 5 * 60_000

export type PendingDiscordInstall = {
  readonly botId: string
  readonly account: string | null
  readonly baselineGuildIds: ReadonlySet<string>
  readonly expiresAt: number
}

const pendingInstalls = new Map<ExecutionHostId, PendingDiscordInstall>()

export function readPendingDiscordInstall(
  hostId: ExecutionHostId,
  botId: string,
  now = Date.now()
): PendingDiscordInstall | null {
  const pending = pendingInstalls.get(hostId)
  if (!pending || now > pending.expiresAt + PENDING_INSTALL_REOPEN_GRACE_MS) {
    pendingInstalls.delete(hostId)
    return null
  }
  return pending.account === hostConnectorAccount(hostId) && pending.botId === botId
    ? pending
    : null
}

export function clearPendingDiscordInstall(hostId: ExecutionHostId): void {
  pendingInstalls.delete(hostId)
}

export function startDiscordInstallWatch(
  hostId: ExecutionHostId,
  pending: Omit<PendingDiscordInstall, 'account'> | null
): DiscordWait {
  if (pending) {
    pendingInstalls.set(hostId, {
      ...pending,
      account: hostConnectorAccount(hostId),
      baselineGuildIds: new Set(pending.baselineGuildIds)
    })
  } else {
    pendingInstalls.delete(hostId)
  }
  return awaitDiscordChange(hostId)
}

export function resumeDiscordInstallWatch(
  hostId: ExecutionHostId,
  pending: PendingDiscordInstall | null,
  current: DiscordWait | null
): DiscordWait | null {
  if (!pending || Date.now() > pending.expiresAt || isDiscordWaitRunning(hostId, current)) {
    return current
  }
  return awaitDiscordChange(hostId)
}

export const readBotDiscord = discord.read
export const refreshBotDiscord = discord.refresh
export const subscribeBotDiscord = discord.subscribe
export const readDiscordAwait = discord.readAwait
export const isDiscordWaitRunning = discord.isWaitRunning
export const stopAwaitingDiscord = discord.stopAwaiting
export const awaitDiscordChange = discord.awaitChange
export const useBotDiscordRead = discord.useRead
export const useBotDiscord = discord.useView
export const useDiscordAwait = discord.useAwait

const NAME_BOT_AGAIN_MS = 60_000
const lastNamed = new Map<string, number>()

/** Names a shown Discord bot to its host's cloud, as Slack's state does, so it answers on this
 *  computer again after a new identity. The answer is the account's, which `useBotDiscord` shows. */
export function useNameDiscordBot(bot: Bot | null): void {
  const hostId = bot?.hostId
  const botId = bot && !bot.shareViewer && botDiscordServers(bot).length > 0 ? bot.id : undefined
  useEffect(() => {
    const key = `${hostId}:${botId}`
    if (!hostId || !botId || Date.now() - (lastNamed.get(key) ?? 0) < NAME_BOT_AGAIN_MS) {
      return
    }
    lastNamed.set(key, Date.now())
    void botDiscordCalls(hostId).state({ botId })
  }, [hostId, botId])
}

/** Subscribes to `hostId`'s Discord state and reports once a fresh snapshot for `key` is published. */
export function useBotDiscordFresh(
  hostId: ExecutionHostId,
  key: string
): { view: BotDiscordView; freshReady: boolean } {
  const view = useBotDiscordRead(hostId)
  const token = `${hostId}:${key}`
  const [readyToken, setReadyToken] = useState<string | null>(null)
  useEffect(() => {
    let active = true
    const before = readBotDiscord(hostId)
    const markIfPublished = (next: BotDiscordView): void => {
      if (active && next !== before && next.status !== 'loading') {
        setReadyToken(token)
        unsubscribe()
      }
    }
    const unsubscribe = subscribeBotDiscord(() => markIfPublished(readBotDiscord(hostId)))
    void refreshBotDiscord(hostId).then(markIfPublished)
    return () => {
      active = false
      unsubscribe()
    }
  }, [hostId, token])
  return { view, freshReady: readyToken === token }
}
