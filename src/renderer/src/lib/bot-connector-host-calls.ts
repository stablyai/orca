// A host's Slack, Linear and GitHub setup (`bots.slack/linear/github/links/connect.*`), run on that host as
// its own Orca account: this app's runtime for its own bots, a paired server's for the server's.
import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import {
  isSharedBotHost,
  sharedBotHostOf
} from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { isRuntimeRequestUnsent, RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { BotRequestUnsent } from '#shared/bots/connectors/bot-github-connect-run'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import {
  BOT_SLACK_DESKTOP_ERRORS,
  BOT_SLACK_REMOVE_TIMEOUT_MS,
  type BotSlackResult,
  type ConnectorBotSlackViaOrcaResponse,
  type SlackPostAs
} from '#shared/connector-bot-slack-contract'
import type { ConnectorDiscordState } from '#shared/connector-bot-discord-contract'
import { CHAT_CONNECT_TIMEOUT_MS } from '#shared/plugins/workers/plugin-chat-protocol'
import {
  CONNECT_ACCOUNT_CHANGED,
  type ConnectorConnectSource,
  type ConnectorSignInSource
} from '#shared/connectors/connector-cloud-contract'
import type { ConnectorLinkKey } from '#shared/connectors/connector-links-contract'
import type {
  ConnectorLinkedAccount,
  ConnectorTripResult,
  ConnectorTripStart,
  ConnectorTripWait
} from '#shared/connectors/connector-connect-result'
import { BOT_TEAMS_STATES } from '#shared/connector-bot-teams-contract'
import { isMicrosoftPageUrl } from '#shared/connectors/microsoft-page-url'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { RpcSendParams } from '#shared/rpc-contract/rpc-send-params'
import type { ParamsThen, TypedReplyMethod } from '#shared/rpc-contract/rpc-typed-call'
import {
  BOT_SLACK_SET_UP_APP_FOR_ACCOUNT_METHOD,
  type BotSlackSetUp as SlackSetUpArgs,
  type SlackPersonLink
} from '#shared/rpc-contract/bots-connector-setup-params'
import { CONNECT_UPDATE_HOST } from '@/lib/host-copy/bot-host-copy'
import { botHostTarget } from './bot-hosts'
import { BOTS_SLACK_SCOPED_REMOVE_RUNTIME_CAPABILITY } from '#shared/bot-runtime-capabilities'

/** The methods that answer `{ ok, value }` themselves. */
type ConnectorMethod = {
  [Method in TypedReplyMethod]: RpcResultByMethod[Method] extends BotSlackResult<unknown>
    ? Method
    : never
}[TypedReplyMethod]

type ConnectorValue<Method extends ConnectorMethod> = Extract<
  RpcResultByMethod[Method],
  { ok: true }
>['value']

type CallScope = { requiredCapability?: string; expectedEnvironmentPairingRevision?: number }

// A wait slice is 45 s on the host; the call allows for the trip there and back.
const TRIP_WAIT_TIMEOUT_MS = 60_000
export const CONNECTOR_TRIP_EXPIRED = 'expired'
export const CONNECTOR_TRIP_CANCELLED = 'cancelled'
const TEAMS_OWNER_UPDATES = 'owner_updates'

export { call as connectorHostCall }

/** An unreachable host, or one too old to have the method, reads as the cloud's plain failure.
 *  `Arm`: the values the params ask for, where a method has several. */
function call<
  Method extends ConnectorMethod,
  Arm extends ConnectorValue<Method> = ConnectorValue<Method>
>(
  hostId: ExecutionHostId,
  method: Method,
  ...rest: ParamsThen<RpcSendParams<Method>, [timeoutMs?: number, scope?: CallScope]>
): Promise<BotSlackResult<Arm>>
/** `connectorTripCalls` alone keeps Teams, which the host refuses here, away from `start`. */
function call(
  hostId: ExecutionHostId,
  method: 'bots.connect.start',
  params: Omit<RpcSendParams<'bots.connect.start'>, 'source'> & { source: ConnectorConnectSource },
  timeoutMs?: number,
  scope?: CallScope
): Promise<BotSlackResult<ConnectorTripStart>>
function call(
  hostId: ExecutionHostId,
  method: ConnectorMethod,
  params?: unknown,
  timeoutMs?: number,
  scope?: CallScope
): Promise<RpcResultByMethod[ConnectorMethod]> {
  const target = botHostTarget(hostId)
  const requiredCapability = scope?.requiredCapability
  return callRuntimeRpc<RpcResultByMethod[ConnectorMethod]>(target, method, params, {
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
              throw new Error('host_lacks_capability')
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
    saveGrant: (args: { refreshToken: string }) => call(hostId, 'bots.slack.saveGrant', args),
    /** Without a team, the bot's first workspace; `teams` lists every one, from a newer cloud. */
    state: (args: { botId: string; teamId?: string }) => call(hostId, 'bots.slack.state', args),
    setUpApp: (args: SlackSetUpArgs) => call(hostId, 'bots.slack.setUpApp', args),
    setUpAppForAccount: (args: SlackSetUpArgs & { expectedAccountId: string }) =>
      callRuntimeRpc(botHostTarget(hostId), BOT_SLACK_SET_UP_APP_FOR_ACCOUNT_METHOD, args).catch(
        (error: unknown): BotSlackResult<ConnectorBotSlackViaOrcaResponse> => ({
          ok: false,
          error:
            isMethodMissing(error, HOSTS_BEFORE.v1_4_291) ||
            (error instanceof RuntimeRpcCallError && error.code === CONNECT_ACCOUNT_CHANGED)
              ? CONNECT_ACCOUNT_CHANGED
              : BOT_SLACK_DESKTOP_ERRORS.failed
        })
      ),
    /** A one-time code this desktop's own Orca account redeems to create the bot's app. */
    handOff: (args: { botId: string; teamId: string }) => call(hostId, 'bots.slack.handOff', args),
    /** After a hand-off: the host records the app as its cloud reads it. */
    adoptApp: (args: { botId: string; teamId: string }) =>
      call(hostId, 'bots.slack.adoptApp', args),
    /** Without a team, every workspace. */
    remove: (args: { botId: string; teamId?: string }, requireScoped = false) =>
      call(
        hostId,
        'bots.slack.remove',
        args,
        BOT_SLACK_REMOVE_TIMEOUT_MS,
        requireScoped
          ? { requiredCapability: BOTS_SLACK_SCOPED_REMOVE_RUNTIME_CAPABILITY }
          : undefined
      ),
    members: (args: { botId: string; query: string; teamId?: string }) =>
      call(hostId, 'bots.slack.members', args),
    setPostAs: (
      args:
        | { botId: string; teamId: string; postAs: SlackPostAs; setupState?: string }
        | { botId: string; teamId: string; cancel: true }
    ) => call(hostId, 'bots.slack.setPostAs', args)
  }
}

export function botLinearCalls(hostId: ExecutionHostId) {
  return {
    state: () => call(hostId, 'bots.linear.state'),
    unlink: (args: { workspaceId: string }) => call(hostId, 'bots.linear.unlink', args),
    members: (args: { workspaceId: string; query: string }) =>
      call(hostId, 'bots.linear.members', args),
    setDefaultBot: (args: { workspaceId: string; botId: string | null }) =>
      call(hostId, 'bots.linear.setDefaultBot', args)
  }
}

export function botGitHubCalls(hostId: ExecutionHostId) {
  return {
    state: () => call(hostId, 'bots.github.state'),
    users: (args: { query: string }) => call(hostId, 'bots.github.users', args),
    /** `userId`: one linked GitHub user; none unlinks them all, as an older host does. */
    unlink: (args: { userId?: string } = {}) => call(hostId, 'bots.github.unlink', args),
    setDefaultBot: (args: { botId: string | null; userId?: string }) =>
      call(hostId, 'bots.github.setDefaultBot', args)
  }
}

/** Hears of the send itself: before it, the computer's version is asked, which fails in the same ways. */
async function unlessUnsent<Result>(
  call: (options: { beforeSend: () => void }) => Promise<Result>
): Promise<Result> {
  let wasSent = false
  return await call({ beforeSend: () => (wasSent = true) }).catch((error: unknown) => {
    throw !wasSent || isRuntimeRequestUnsent(error) ? new BotRequestUnsent() : error
  })
}

/** Connecting an account to one bot; each call fails as the host's refusal or its absence does. */
export function botGitHubConnectCalls(hostId: ExecutionHostId, botId: string) {
  const target = botHostTarget(hostId)
  return {
    start: () =>
      unlessUnsent((sent) => callRuntimeRpc(target, 'bots.github.connectAccount', { botId }, sent)),
    state: (connectId: string) => callRuntimeRpc(target, 'bots.github.connectState', { connectId }),
    use: (connectId: string) =>
      unlessUnsent((sent) => callRuntimeRpc(target, 'bots.github.useAccount', { connectId }, sent)),
    cancel: (connectId: string) =>
      callRuntimeRpc(target, 'bots.github.cancelConnect', { connectId }),
    disconnect: (login: string) =>
      callRuntimeRpc(target, 'bots.github.disconnectAccount', { botId, login })
  }
}

export function botDiscordCalls(hostId: ExecutionHostId) {
  return {
    /** A server too old to have Discord reads as needing an update, not a plain failure. */
    state: () =>
      callRuntimeRpc(botHostTarget(hostId), 'bots.discord.state').catch(
        (error: unknown): BotSlackResult<ConnectorDiscordState> => ({
          ok: false,
          error: isMethodMissing(error, HOSTS_BEFORE.v1_4_299)
            ? CONNECT_UPDATE_HOST
            : BOT_SLACK_DESKTOP_ERRORS.failed
        })
      ),
    install: () => call(hostId, 'bots.discord.install'),
    guilds: () => call(hostId, 'bots.discord.guilds'),
    join: (args: { guildId: string }) => call(hostId, 'bots.discord.join', args),
    people: (args: { guildId: string; query: string }) => call(hostId, 'bots.discord.people', args),
    setDefaultBot: (args: { botId: string | null; guildId?: string; userId?: string }) =>
      call(hostId, 'bots.discord.setDefaultBot', args),
    disconnect: (args: { guildId: string }) => call(hostId, 'bots.discord.disconnect', args),
    unlink: (args: { userId: string }) => call(hostId, 'bots.discord.unlink', args)
  }
}

export function botTelegramCalls(hostId: ExecutionHostId) {
  return {
    state: () => call(hostId, 'bots.telegram.state'),
    startPairing: (args: {
      botId: string
      replaceTelegramBotId?: string
      profilePhotoJpeg?: string
    }) => call(hostId, 'bots.telegram.startPairing', args),
    pollPairing: (args: { pairingId: string }) => call(hostId, 'bots.telegram.pollPairing', args),
    cancelPairing: (args: { pairingId: string }) =>
      call(hostId, 'bots.telegram.cancelPairing', args),
    clearWebhookAndConnect: (args: { pairingId: string }) =>
      call(hostId, 'bots.telegram.clearWebhookAndConnect', args),
    connectToken: (args: { botId: string; token: string; replaceTelegramBotId?: string }) =>
      call(hostId, 'bots.telegram.connectToken', args),
    claimState: (args: { telegramBotId: string }) => call(hostId, 'bots.telegram.claimState', args),
    checkPrivacy: (args: { telegramBotId: string }) =>
      call(hostId, 'bots.telegram.checkPrivacy', args),
    retry: (args: { telegramBotId: string }) => call(hostId, 'bots.telegram.retry', args),
    people: (args: { telegramBotId: string; query: string }) =>
      call(hostId, 'bots.telegram.people', {
        ...args,
        apps: true
      }),
    disconnect: (args: { botId: string; telegramBotId: string }) =>
      call(hostId, 'bots.telegram.disconnect', args),
    exportDiagnostics: (args: { telegramBotId: string }) =>
      call(hostId, 'bots.telegram.exportDiagnostics', args)
  }
}

export function botTeamsCalls(hostId: ExecutionHostId) {
  return {
    /** Refused with `teams_off` where the computer's Orca account doesn't have Teams. */
    offered: () =>
      callRuntimeRpc(botHostTarget(hostId), 'bots.teams.offered').catch(
        (error: unknown): RpcResultByMethod['bots.teams.offered'] => ({
          ok: false,
          // An owner's older Orca refuses a teammate every question about Teams but its state.
          error:
            isSharedBotHost(hostId) &&
            (isMethodMissing(error, HOSTS_BEFORE.v1_4_327) ||
              (error instanceof RuntimeRpcCallError && error.code === 'forbidden'))
              ? TEAMS_OWNER_UPDATES
              : BOT_SLACK_DESKTOP_ERRORS.failed
        })
      ),
    state: async (args: { botId: string }): Promise<RpcResultByMethod['bots.teams.state']> => {
      const state = await call(hostId, 'bots.teams.state', args)
      return state.ok
        ? {
            ok: true,
            value: {
              companies: state.value.companies.map(({ actionUrl, ...company }) => ({
                ...company,
                // A newer server's own state reads as one nobody here can check.
                state: BOT_TEAMS_STATES.includes(company.state) ? company.state : 'unknown',
                ...(actionUrl && isMicrosoftPageUrl(actionUrl) ? { actionUrl } : {})
              }))
            }
          }
        : state
    },
    people: (args: { botId: string; companyId: string; query: string }) =>
      call(hostId, 'bots.teams.people', args),
    /** Answers with the page where the company's admin deletes what is left, if something is. */
    disconnect: async (args: {
      botId: string
      companyId: string
    }): Promise<BotSlackResult<{ adminUrl: string } | undefined>> => {
      const removed = await call(hostId, 'bots.teams.disconnect', args)
      const adminUrl = removed.ok ? removed.value?.adminUrl : undefined
      return removed.ok
        ? { ok: true, value: adminUrl && isMicrosoftPageUrl(adminUrl) ? { adminUrl } : undefined }
        : removed
    },
    /** Whether Teams shows the bot's name of today; it asks Microsoft every time. */
    name: (args: { botId: string; companyId: string }) => call(hostId, 'bots.teams.name', args),
    /** The app for the company's Teams admin to upload, made anew on each ask. */
    file: (args: { botId: string; companyId: string }) => call(hostId, 'bots.teams.file', args)
  }
}

/** "Link Orca account" in Teams: starts the sign-in of whom `pressed` was made for, at this computer's own account. */
export const teamsLinkMeStart =
  (hostId: ExecutionHostId, pressed: string): ConnectorTripCalls['start'] =>
  async () => {
    const started = await call(hostId, 'bots.teams.linkMe', { pressed })
    return !started.ok || isMicrosoftPageUrl(started.value.authorizeUrl)
      ? started
      : { ok: false, error: BOT_SLACK_DESKTOP_ERRORS.failed }
  }

/** A Teams trip starts with its bot, in place of `connectorTripCalls().start`. */
export function teamsSetupStart(
  hostId: ExecutionHostId,
  botId: string,
  expectedEnvironmentPairingRevision?: number
): ConnectorTripCalls['start'] {
  return async (switchAccount, _addAccess, returnTo, clientLoopback) => {
    const started = await call(
      hostId,
      'bots.teams.setUp',
      {
        botId,
        switchAccount,
        ...(returnTo ? { returnTo } : {}),
        ...(returnTo === 'client' && clientLoopback ? { clientLoopback } : {})
      },
      undefined,
      expectedEnvironmentPairingRevision === undefined
        ? undefined
        : { expectedEnvironmentPairingRevision }
    )
    if (!started.ok) {
      return started
    }
    const { allowUrl, ...trip } = started.value
    return isMicrosoftPageUrl(trip.authorizeUrl)
      ? {
          ok: true,
          value: { ...trip, ...(allowUrl && isMicrosoftPageUrl(allowUrl) ? { allowUrl } : {}) }
        }
      : { ok: false, error: BOT_SLACK_DESKTOP_ERRORS.failed }
  }
}

/** Past the time a plugin has to connect, twice where unreadable logins are given up: first to try the login. */
const PLUGIN_CONNECT_TIMEOUT_MS = 2 * CHAT_CONNECT_TIMEOUT_MS + 30_000

export function botPluginCalls(hostId: ExecutionHostId) {
  return {
    state: () => call(hostId, 'bots.plugin.state'),
    connect: (args: {
      botId: string
      pluginKey: string
      app: string
      login: Record<string, string>
      accountId?: string
      replaceUnreadable?: true
    }) => call(hostId, 'bots.plugin.connect', args, PLUGIN_CONNECT_TIMEOUT_MS),
    /** The answer that ends it also connects the account. */
    signIn: (args: {
      botId: string
      signIn: string
      answer?: { ask: string; typed: Record<string, string> }
    }) => call(hostId, 'bots.plugin.signIn', args, PLUGIN_CONNECT_TIMEOUT_MS),
    stopSignIn: (args: { botId: string; signIn: string }) =>
      call(hostId, 'bots.plugin.stopSignIn', args),
    claimState: (args: { botId: string; accountId: string }) =>
      call(hostId, 'bots.plugin.claimState', args),
    retry: (args: { botId: string; accountId: string }) => call(hostId, 'bots.plugin.retry', args),
    disconnect: (args: { botId: string; accountId: string }) =>
      call(hostId, 'bots.plugin.disconnect', args),
    people: (args: { botId: string; accountId: string; query: string }) =>
      call(hostId, 'bots.plugin.people', args)
  }
}

export function connectorLinksCalls(hostId: ExecutionHostId) {
  return {
    list: () => call(hostId, 'bots.links.list'),
    unlink: (link: ConnectorLinkKey) => call(hostId, 'bots.links.unlink', link)
  }
}

export type ConnectorTripCalls = {
  /** The page to open once the host listens for its return; `addAccess` / `clientLoopback` come
   *  back from a host that has them. */
  start: (
    switchAccount: boolean,
    addAccess?: { workspace?: string },
    returnTo?: 'client',
    clientLoopback?: { port: number; nonce: string }
  ) => Promise<BotSlackResult<ConnectorTripStart>>
  /** One slice of waiting for the trip's end. */
  wait: (tripId: string) => Promise<ConnectorTripWait>
  /** With a trip, ends that one alone. */
  cancel: (tripId?: string) => Promise<unknown>
  redeem: (result: string) => Promise<BotSlackResult<ConnectorLinkedAccount>>
}

/** Teams has no `start`: its trip starts at `bots.teams.setUp`. */
export function connectorTripCalls(
  hostId: ExecutionHostId,
  source: ConnectorSignInSource,
  expectedEnvironmentPairingRevision?: number,
  slackLink?: SlackPersonLink
): ConnectorTripCalls
export function connectorTripCalls(
  hostId: ExecutionHostId,
  source: ConnectorConnectSource,
  expectedEnvironmentPairingRevision?: number
): Omit<ConnectorTripCalls, 'start'>
export function connectorTripCalls(
  hostId: ExecutionHostId,
  source: ConnectorConnectSource,
  expectedEnvironmentPairingRevision?: number,
  slackLink?: SlackPersonLink
): ConnectorTripCalls {
  const scope =
    expectedEnvironmentPairingRevision === undefined
      ? undefined
      : { expectedEnvironmentPairingRevision }
  // A teammate's own trip on a shared bot's host, which takes nothing else of theirs.
  const shared = source === 'teams' ? sharedBotHostOf(hostId) : null
  const own = shared && {
    wait: (tripId: string) =>
      callRuntimeRpc(
        botHostTarget(hostId),
        'bots.teams.wait',
        { botId: shared.botId, tripId },
        { timeoutMs: TRIP_WAIT_TIMEOUT_MS, ...scope }
      ),
    cancel: () => call(hostId, 'bots.teams.cancel', { botId: shared.botId }, undefined, scope),
    redeem: (result: string) =>
      call(hostId, 'bots.teams.redeem', { botId: shared.botId, result }, undefined, scope)
  }
  return {
    start: (switchAccount, addAccess, returnTo, clientLoopback) =>
      call(
        hostId,
        'bots.connect.start',
        {
          source,
          switchAccount,
          ...(addAccess ? { addAccess } : {}),
          ...slackLink,
          ...(returnTo ? { returnTo } : {}),
          ...(returnTo === 'client' && clientLoopback ? { clientLoopback } : {})
        },
        undefined,
        scope
      ),
    wait: (tripId) =>
      callRuntimeRpc(
        botHostTarget(hostId),
        'bots.connect.wait',
        { tripId },
        { timeoutMs: TRIP_WAIT_TIMEOUT_MS, ...scope }
      ),
    cancel: (tripId) =>
      (scope
        ? callRuntimeRpc(botHostTarget(hostId), 'bots.connect.cancel', { source, tripId }, scope)
        : callRuntimeRpc(botHostTarget(hostId), 'bots.connect.cancel', { source, tripId })
      ).catch(() => {}),
    redeem: (result) => call(hostId, 'bots.connect.redeem', { source, result }, undefined, scope),
    ...own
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
