// Each host account's Discord links and servers as Orca Cloud reports them, read on demand and
// shared by every Discord surface for that host (createConnectorHostState).
import {
  BOT_DISCORD_OFF,
  type ConnectorDiscordState
} from '../../../shared/connector-bot-discord-contract'
import { BOT_SLACK_DESKTOP_ERRORS } from '../../../shared/connector-bot-slack-contract'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import { botDiscordCalls } from './bot-connector-host-calls'
import { connectorReturnUrl } from './browser-return-watch'
import {
  type AwaitConnectorOptions,
  type ConnectorAwait,
  type ConnectorWait,
  createConnectorHostState
} from './connector-host-state'

/** `off`: the cloud has Discord off (404), so Discord surfaces stay hidden. */
export type BotDiscordView =
  | { status: 'loading' }
  | { status: 'off' }
  | { status: 'ready'; discord: ConnectorDiscordState }
  | { status: 'failed'; error: string }

export type DiscordAwait = ConnectorAwait
export type DiscordWait = ConnectorWait
export type AwaitDiscordOptions = AwaitConnectorOptions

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
  shape: linkShape,
  returnUrl: () => lastCallbackOriginUrl
})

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
