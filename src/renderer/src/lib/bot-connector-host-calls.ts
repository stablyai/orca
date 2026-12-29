// A host's Slack, Linear and GitHub setup (`bots.slack/linear/github/links/connect.*`), run on that host as
// its own Orca account: this app's runtime for its own bots, a paired server's for the server's.
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import type { RpcMethodName } from '../../../shared/rpc-contract/rpc-params-catalog.generated'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import {
  BOT_SLACK_DESKTOP_ERRORS,
  BOT_SLACK_REMOVE_TIMEOUT_MS,
  type BotSlackResult,
  type ConnectorBotSlackHandOffResponse,
  type ConnectorBotSlackMembersResponse,
  type ConnectorBotSlackPostAsResponse,
  type ConnectorBotSlackStateResponse,
  type ConnectorBotSlackViaOrcaResponse,
  type SlackPostAs
} from '../../../shared/connector-bot-slack-contract'
import type {
  ConnectorLinearMembersResponse,
  ConnectorLinearState
} from '../../../shared/connector-bot-linear-contract'
import type {
  ConnectorGitHubState,
  ConnectorGitHubUsersResponse
} from '../../../shared/connector-bot-github-contract'
import type {
  ConnectorDiscordDisconnectResponse,
  ConnectorDiscordGuildsResponse,
  ConnectorDiscordInstallResponse,
  ConnectorDiscordJoinGuildResponse,
  ConnectorDiscordPeopleResponse,
  ConnectorDiscordState
} from '../../../shared/connector-bot-discord-contract'
import type {
  ConnectorTelegramCheckPrivacyResult,
  ConnectorTelegramClaimResult,
  ConnectorTelegramDiagnosticsResult,
  ConnectorTelegramFinishConnectResult,
  ConnectorTelegramPairingPollResult,
  ConnectorTelegramPairingStartResult,
  ConnectorTelegramPeopleResult,
  ConnectorTelegramState
} from '../../../shared/connector-bot-telegram-contract'
import type {
  ConnectorPluginClaim,
  ConnectorPluginRefusal,
  ConnectorPluginSignIn,
  ConnectorPluginState
} from '#shared/connector-bot-plugin-contract'
import { CHAT_CONNECT_TIMEOUT_MS } from '#shared/plugins/workers/plugin-chat-protocol'
import {
  CONNECT_ACCOUNT_CHANGED,
  type ConnectorConnectSource
} from '../../../shared/connectors/connector-cloud-contract'
import type {
  ConnectorLinkKey,
  ConnectorLinksResponse
} from '../../../shared/connectors/connector-links-contract'
import {
  BOT_SLACK_SET_UP_APP_FOR_ACCOUNT_METHOD,
  type BotSlackSetUp as SlackSetUpArgs
} from '../../../shared/rpc-contract/bots-connector-setup-params'
import type { ConnectorConnectRedeem } from '../../../../cloud/packages/connector-contract/src/connect-messages'
import { CONNECT_UPDATE_HOST } from '@/lib/host-copy/bot-host-copy'
import { botHostTarget } from './bot-hosts'
import { BOTS_SLACK_SCOPED_REMOVE_RUNTIME_CAPABILITY } from '../../../shared/bot-runtime-capabilities'

/** A trip's end: the linked account, or null when it ends at "Open Orca" and its deep link redeems. */
export type ConnectorTripResult = BotSlackResult<ConnectorConnectRedeem | null>
export type ConnectorTripWait =
  | { state: 'waiting' }
  | { state: 'done'; result: ConnectorTripResult }

// A wait slice is 45 s on the host; the call allows for the trip there and back.
const TRIP_WAIT_TIMEOUT_MS = 60_000
export const CONNECTOR_TRIP_EXPIRED = 'expired'
export const CONNECTOR_TRIP_CANCELLED = 'cancelled'

export { call as connectorHostCall }

/** An unreachable host, or one too old to have the method, reads as the cloud's plain failure. */
function call<T>(
  hostId: ExecutionHostId,
  method: RpcMethodName,
  params?: unknown,
  timeoutMs?: number,
  scope?: { requiredCapability?: string; expectedEnvironmentPairingRevision?: number }
): Promise<BotSlackResult<T>> {
  const target = botHostTarget(hostId)
  const requiredCapability = scope?.requiredCapability
  return callRuntimeRpc<BotSlackResult<T>>(target, method, params, {
    timeoutMs,
    ...(scope?.expectedEnvironmentPairingRevision === undefined
      ? {}
      : { expectedEnvironmentPairingRevision: scope.expectedEnvironmentPairingRevision }),
    ...(requiredCapability
      ? {
          paramsForStatus: (status) => {
            if (
              target.kind === 'environment' &&
              !status?.capabilities?.includes(requiredCapability)
            ) {
              throw new Error('host_lacks_scoped_slack_remove')
            }
            return params
          }
        }
      : {})
  }).catch(() => ({
    ok: false,
    error: BOT_SLACK_DESKTOP_ERRORS.failed
  }))
}

export function botSlackCalls(hostId: ExecutionHostId) {
  return {
    /** The token is handed to the host's cloud and nowhere else. */
    saveGrant: (args: { refreshToken: string }) =>
      call<{ teamId: string }>(hostId, 'bots.slack.saveGrant', args),
    /** Without a team, the bot's first workspace; `teams` lists every one, from a newer cloud. */
    state: (args: { botId: string; teamId?: string }) =>
      call<ConnectorBotSlackStateResponse>(hostId, 'bots.slack.state', args),
    setUpApp: (args: SlackSetUpArgs) =>
      call<ConnectorBotSlackViaOrcaResponse>(hostId, 'bots.slack.setUpApp', args),
    setUpAppForAccount: (args: SlackSetUpArgs & { expectedAccountId: string }) =>
      callRuntimeRpc(botHostTarget(hostId), BOT_SLACK_SET_UP_APP_FOR_ACCOUNT_METHOD, args).catch(
        (error: unknown): BotSlackResult<ConnectorBotSlackViaOrcaResponse> => ({
          ok: false,
          error:
            error instanceof RuntimeRpcCallError &&
            (error.code === CONNECT_ACCOUNT_CHANGED || error.code === 'method_not_found')
              ? CONNECT_ACCOUNT_CHANGED
              : BOT_SLACK_DESKTOP_ERRORS.failed
        })
      ),
    /** A one-time code this desktop's own Orca account redeems to create the bot's app. */
    handOff: (args: { botId: string; teamId: string }) =>
      call<ConnectorBotSlackHandOffResponse>(hostId, 'bots.slack.handOff', args),
    /** After a hand-off: the host records the app as its cloud reads it. */
    adoptApp: (args: { botId: string; teamId: string }) =>
      call<undefined>(hostId, 'bots.slack.adoptApp', args),
    /** Without a team, every workspace. */
    remove: (args: { botId: string; teamId?: string }, requireScoped = false) =>
      call<undefined>(
        hostId,
        'bots.slack.remove',
        args,
        BOT_SLACK_REMOVE_TIMEOUT_MS,
        requireScoped
          ? { requiredCapability: BOTS_SLACK_SCOPED_REMOVE_RUNTIME_CAPABILITY }
          : undefined
      ),
    members: (args: { botId: string; query: string; teamId?: string }) =>
      call<ConnectorBotSlackMembersResponse>(hostId, 'bots.slack.members', args),
    setPostAs: (
      args:
        | { botId: string; teamId: string; postAs: SlackPostAs; setupState?: string }
        | { botId: string; teamId: string; cancel: true }
    ) => call<ConnectorBotSlackPostAsResponse | undefined>(hostId, 'bots.slack.setPostAs', args)
  }
}

export function botLinearCalls(hostId: ExecutionHostId) {
  return {
    state: () => call<ConnectorLinearState>(hostId, 'bots.linear.state'),
    unlink: (args: { workspaceId: string }) => call<undefined>(hostId, 'bots.linear.unlink', args),
    members: (args: { workspaceId: string; query: string }) =>
      call<ConnectorLinearMembersResponse>(hostId, 'bots.linear.members', args),
    setDefaultBot: (args: { workspaceId: string; botId: string | null }) =>
      call<undefined>(hostId, 'bots.linear.setDefaultBot', args)
  }
}

export function botGitHubCalls(hostId: ExecutionHostId) {
  return {
    state: () => call<ConnectorGitHubState>(hostId, 'bots.github.state'),
    users: (args: { query: string }) =>
      call<ConnectorGitHubUsersResponse>(hostId, 'bots.github.users', args),
    /** `userId`: one linked GitHub user; none unlinks them all, as an older host does. */
    unlink: (args: { userId?: string } = {}) => call<undefined>(hostId, 'bots.github.unlink', args),
    setDefaultBot: (args: { botId: string | null; userId?: string }) =>
      call<undefined>(hostId, 'bots.github.setDefaultBot', args)
  }
}

export function botDiscordCalls(hostId: ExecutionHostId) {
  return {
    /** A server too old to have Discord reads as needing an update, not a plain failure. */
    state: () =>
      callRuntimeRpc(botHostTarget(hostId), 'bots.discord.state').catch(
        (error: unknown): BotSlackResult<ConnectorDiscordState> => ({
          ok: false,
          error:
            error instanceof RuntimeRpcCallError && error.code === 'method_not_found'
              ? CONNECT_UPDATE_HOST
              : BOT_SLACK_DESKTOP_ERRORS.failed
        })
      ),
    install: () => call<ConnectorDiscordInstallResponse>(hostId, 'bots.discord.install'),
    guilds: () => call<ConnectorDiscordGuildsResponse>(hostId, 'bots.discord.guilds'),
    join: (args: { guildId: string }) =>
      call<ConnectorDiscordJoinGuildResponse>(hostId, 'bots.discord.join', args),
    people: (args: { guildId: string; query: string }) =>
      call<ConnectorDiscordPeopleResponse>(hostId, 'bots.discord.people', args),
    setDefaultBot: (args: { botId: string | null; guildId?: string; userId?: string }) =>
      call<undefined>(hostId, 'bots.discord.setDefaultBot', args),
    disconnect: (args: { guildId: string }) =>
      call<ConnectorDiscordDisconnectResponse>(hostId, 'bots.discord.disconnect', args),
    unlink: (args: { userId: string }) => call<undefined>(hostId, 'bots.discord.unlink', args)
  }
}

export function botTelegramCalls(hostId: ExecutionHostId) {
  return {
    state: () => call<ConnectorTelegramState>(hostId, 'bots.telegram.state'),
    startPairing: (args: {
      botId: string
      replaceTelegramBotId?: string
      profilePhotoJpeg?: string
    }) => call<ConnectorTelegramPairingStartResult>(hostId, 'bots.telegram.startPairing', args),
    pollPairing: (args: { pairingId: string }) =>
      call<ConnectorTelegramPairingPollResult>(hostId, 'bots.telegram.pollPairing', args),
    cancelPairing: (args: { pairingId: string }) =>
      call<undefined>(hostId, 'bots.telegram.cancelPairing', args),
    clearWebhookAndConnect: (args: { pairingId: string }) =>
      call<ConnectorTelegramFinishConnectResult>(
        hostId,
        'bots.telegram.clearWebhookAndConnect',
        args
      ),
    connectToken: (args: { botId: string; token: string; replaceTelegramBotId?: string }) =>
      call<ConnectorTelegramClaimResult>(hostId, 'bots.telegram.connectToken', args),
    claimState: (args: { telegramBotId: string }) =>
      call<ConnectorTelegramClaimResult>(hostId, 'bots.telegram.claimState', args),
    checkPrivacy: (args: { telegramBotId: string }) =>
      call<ConnectorTelegramCheckPrivacyResult>(hostId, 'bots.telegram.checkPrivacy', args),
    retry: (args: { telegramBotId: string }) =>
      call<undefined>(hostId, 'bots.telegram.retry', args),
    people: (args: { telegramBotId: string; query: string }) =>
      call<ConnectorTelegramPeopleResult>(hostId, 'bots.telegram.people', {
        ...args,
        apps: true
      }),
    disconnect: (args: { botId: string; telegramBotId: string }) =>
      call<undefined>(hostId, 'bots.telegram.disconnect', args),
    exportDiagnostics: (args: { telegramBotId: string }) =>
      call<ConnectorTelegramDiagnosticsResult>(hostId, 'bots.telegram.exportDiagnostics', args)
  }
}

/** Past the time a plugin has to connect, after its last connection was closed. */
const PLUGIN_CONNECT_TIMEOUT_MS = CHAT_CONNECT_TIMEOUT_MS + 30_000

export function botPluginCalls(hostId: ExecutionHostId) {
  return {
    state: () => call<ConnectorPluginState>(hostId, 'bots.plugin.state'),
    connect: (args: {
      botId: string
      pluginKey: string
      app: string
      login: Record<string, string>
      accountId?: string
      replaceUnreadable?: true
    }) =>
      call<ConnectorPluginClaim | ConnectorPluginRefusal | ConnectorPluginSignIn>(
        hostId,
        'bots.plugin.connect',
        args,
        PLUGIN_CONNECT_TIMEOUT_MS
      ),
    /** The answer that ends it also connects the account. */
    signIn: (args: {
      botId: string
      signIn: string
      answer?: { ask: string; typed: Record<string, string> }
    }) =>
      call<ConnectorPluginClaim | ConnectorPluginRefusal | ConnectorPluginSignIn>(
        hostId,
        'bots.plugin.signIn',
        args,
        PLUGIN_CONNECT_TIMEOUT_MS
      ),
    stopSignIn: (args: { botId: string; signIn: string }) =>
      call<undefined>(hostId, 'bots.plugin.stopSignIn', args),
    claimState: (args: { botId: string; accountId: string }) =>
      call<ConnectorPluginClaim | null>(hostId, 'bots.plugin.claimState', args),
    retry: (args: { botId: string; accountId: string }) =>
      call<undefined>(hostId, 'bots.plugin.retry', args),
    disconnect: (args: { botId: string; accountId: string }) =>
      call<undefined>(hostId, 'bots.plugin.disconnect', args),
    people: (args: { botId: string; accountId: string; query: string }) =>
      call<ConnectorTelegramPeopleResult>(hostId, 'bots.plugin.people', args)
  }
}

export function connectorLinksCalls(hostId: ExecutionHostId) {
  return {
    list: () => call<ConnectorLinksResponse>(hostId, 'bots.links.list'),
    unlink: (link: ConnectorLinkKey) => call<undefined>(hostId, 'bots.links.unlink', link)
  }
}

export function connectorTripCalls(
  hostId: ExecutionHostId,
  source: ConnectorConnectSource,
  expectedEnvironmentPairingRevision?: number
) {
  const scope =
    expectedEnvironmentPairingRevision === undefined
      ? undefined
      : { expectedEnvironmentPairingRevision }
  return {
    /** The page to open once the host listens for its return; `addAccess` / `clientLoopback` come
     *  back from a host that has them. */
    start: (
      switchAccount: boolean,
      addAccess?: { workspace?: string },
      returnTo?: 'client',
      clientLoopback?: { port: number; nonce: string }
    ) =>
      call<{ tripId: string; authorizeUrl: string; addAccess?: true; clientLoopback?: true }>(
        hostId,
        'bots.connect.start',
        {
          source,
          switchAccount,
          ...(addAccess ? { addAccess } : {}),
          ...(returnTo ? { returnTo } : {}),
          ...(returnTo === 'client' && clientLoopback ? { clientLoopback } : {})
        },
        undefined,
        scope
      ),
    /** One slice of waiting for the trip's end. */
    wait: (tripId: string): Promise<ConnectorTripWait> =>
      callRuntimeRpc<ConnectorTripWait>(
        botHostTarget(hostId),
        'bots.connect.wait',
        { tripId },
        { timeoutMs: TRIP_WAIT_TIMEOUT_MS, ...scope }
      ),
    cancel: () =>
      (scope
        ? callRuntimeRpc(botHostTarget(hostId), 'bots.connect.cancel', { source }, scope)
        : callRuntimeRpc(botHostTarget(hostId), 'bots.connect.cancel', { source })
      ).catch(() => {}),
    redeem: (result: string) =>
      call<ConnectorConnectRedeem>(
        hostId,
        'bots.connect.redeem',
        { source, result },
        undefined,
        scope
      )
  }
}

/** Follows the host's wait slices while this window still owns the trip. */
export async function waitForConnectorTrip(
  calls: ReturnType<typeof connectorTripCalls>,
  tripId: string,
  isCurrent: () => boolean,
  until: number
): Promise<ConnectorTripResult> {
  while (isCurrent()) {
    const waited = await calls.wait(tripId).catch(() => null)
    if (waited?.state === 'done') {
      return waited.result
    }
    if (Date.now() > until) {
      return { ok: false, error: CONNECTOR_TRIP_EXPIRED }
    }
    if (!waited) {
      // The host keeps the trip during a dropped connection.
      await new Promise((resolve) => setTimeout(resolve, 2_000))
    }
  }
  return { ok: false, error: CONNECTOR_TRIP_CANCELLED }
}
