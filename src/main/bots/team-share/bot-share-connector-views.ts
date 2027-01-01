// What a teammate reads of the shared agent's connectors: which ones it has, where, and whether they
// work. Each view is built field by field from an allowlist, never by trimming the owner's answer, so a
// field the cloud or host adds later never reaches a teammate unread. No secret, app id, install or
// sign-in link, or other agent's id is on any list.
import { botDiscordServers, botLinearWorkspaces, type Bot } from '#shared/bot-types'
import type { BotOwnTool, BotToolProblem, BotTools } from '#shared/bot-tools'
import type { BotToolSignInStatus } from '#shared/bot-tool-sign-in'
import type { ComposioConnections, ComposioStatus } from '#shared/composio/composio-apps'
import type {
  ConnectorBotSlackState,
  ConnectorBotSlackStateResponse
} from '#shared/connector-bot-slack-contract'
import type { ConnectorLinearState } from '#shared/connector-bot-linear-contract'
import {
  gitHubLinkedAccounts,
  gitHubUserFor,
  type ConnectorGitHubState
} from '#shared/connector-bot-github-contract'
import type {
  ConnectorDiscordGuild,
  ConnectorDiscordState,
  ConnectorDiscordUser
} from '#shared/connector-bot-discord-contract'
import {
  BOT_TELEGRAM_LINK_LIMIT,
  BOT_TELEGRAM_NOT_CONNECTED,
  BOT_TELEGRAM_OFF,
  BOT_TELEGRAM_TOKEN_IN_USE,
  BOT_TELEGRAM_TOKEN_REJECTED,
  type ConnectorTelegramState
} from '#shared/connector-bot-telegram-contract'
import {
  BOT_LARK_OFF,
  LARK_CONNECT_ERRORS,
  type ConnectorLarkAppStatus,
  type ConnectorLarkState
} from '#shared/connector-bot-lark-contract'
import { BOT_PLUGIN_OFF, type ConnectorPluginState } from '#shared/connector-bot-plugin-contract'
import {
  BOT_WECOM_BOT_ID_IN_USE,
  BOT_WECOM_CONNECT_FAILED,
  BOT_WECOM_CREDENTIALS_REJECTED,
  BOT_WECOM_LINK_LIMIT,
  BOT_WECOM_NOT_CONNECTED,
  BOT_WECOM_OFF,
  BOT_WECOM_PAUSED_BY_PEER,
  type ConnectorWeComBotStatus,
  type ConnectorWeComState
} from '#shared/connector-bot-wecom-contract'
import {
  LOCAL_CONNECTOR_CREDENTIALS_UNREADABLE,
  LOCAL_CONNECTOR_HOST_START_FAILED
} from '#shared/connectors/local-connector-host-contract'
import {
  BOT_TEAMS_ERRORS,
  type ConnectorBotTeamsCompany
} from '#shared/connector-bot-teams-contract'
import type { GoogleAccountView, GoogleStatusView } from '#shared/google/google-connect-types'
import { CONNECTOR_CONNECT_ERRORS } from '../../../../cloud/packages/connector-contract/src/connect-messages'
import { DEFAULT_CONNECTOR_ORIGIN } from '../../connector-cloud/connector-origin'
import { publicTeamsPage } from '#shared/connectors/microsoft-page-url'
import type { AddedReplyField } from '#shared/rpc-contract/added-reply-field'

/** Another agent's id reads as none, so a teammate never learns of the owner's other agents. */
const onlyShared = (botId: string | null, sharedBotId: string | undefined): string | null =>
  botId === sharedBotId ? botId : null

function slackState(state: ConnectorBotSlackState): ConnectorBotSlackState {
  switch (state.state) {
    case 'not_created':
      return { state: 'not_created' }
    case 'uncertain':
    case 'grant_expired':
      return { state: state.state, teamId: state.teamId }
    case 'created':
      return {
        state: 'created',
        teamId: state.teamId,
        appId: state.appId,
        oauthFailure: state.oauthFailure
      }
    case 'installed':
      return {
        state: 'installed',
        teamId: state.teamId,
        appId: state.appId,
        botUserId: state.botUserId,
        installerUserId: state.installerUserId,
        teamName: state.teamName,
        installerName: state.installerName,
        updateNeeded: state.updateNeeded,
        updateAvailable: state.updateAvailable,
        postAs: state.postAs,
        postAsPending: state.postAsPending,
        poster: state.poster
          ? { name: state.poster.name, avatarUrl: state.poster.avatarUrl }
          : undefined,
        computerName: state.computerName
      }
  }
}

export function botShareSlackState(
  state: ConnectorBotSlackStateResponse
): ConnectorBotSlackStateResponse {
  return {
    ...slackState(state),
    ...(state.teams
      ? ({ teams: state.teams.map(slackState) } satisfies AddedReplyField<
          ConnectorBotSlackStateResponse,
          'teams'
        >)
      : {})
  }
}

// Linear, GitHub and Discord answer for the owner's whole account, so these views take the shared bot's
// record and keep what its own rows show: its places, and the account each names.

export function botShareLinearState(
  state: ConnectorLinearState,
  sharedBot: Pick<Bot, 'id' | 'linear' | 'linearWorkspaces'> | undefined
): ConnectorLinearState {
  const own = sharedBot ? botLinearWorkspaces(sharedBot).map((link) => link.workspaceId) : []
  return {
    installUrl: '',
    workspaces: state.workspaces
      .filter((workspace) => own.includes(workspace.workspaceId))
      .map((workspace) => ({
        workspaceId: workspace.workspaceId,
        name: workspace.name,
        urlKey: workspace.urlKey,
        installed: workspace.installed,
        userId: workspace.userId,
        userName: workspace.userName,
        defaultBotId: onlyShared(workspace.defaultBotId, sharedBot?.id)
      }))
  }
}

/** The orgs the bot is in, each with the one login its row names, and by name those it can be put back
 *  in; nothing while the bot is off GitHub. */
export function botShareGitHubState(
  state: ConnectorGitHubState,
  sharedBot: Pick<Bot, 'id' | 'github'> | undefined
): ConnectorGitHubState {
  if (!sharedBot?.github) {
    return { installUrl: '', account: null, installations: [], defaultBotId: null }
  }
  const removed = sharedBot.github.removedInstallationIds ?? []
  const active = state.installations
    .map((entry) => entry.installationId)
    .filter((id) => !removed.includes(id))
  // In no org, the row is GitHub's own: it names the first login and lists every org.
  const first = active.length === 0 ? gitHubUserFor(state, undefined) : null
  const namedBy = new Map(active.map((id) => [id, gitHubUserFor(state, id)?.userId]))
  const accounts = gitHubLinkedAccounts(state)
    .filter(
      ({ userId }) => userId === first?.userId || active.some((id) => namedBy.get(id) === userId)
    )
    .map(({ userId, login, installations, defaultBotId }) => ({
      userId,
      login,
      installations: installations.filter((id) => first || namedBy.get(id) === userId),
      defaultBotId: onlyShared(defaultBotId, sharedBot.id)
    }))
  const account = accounts[0]
  return {
    installUrl: '',
    account: account ? { userId: account.userId, login: account.login } : null,
    ...(state.accounts
      ? ({ accounts } satisfies AddedReplyField<ConnectorGitHubState, 'accounts'>)
      : {}),
    installations: state.installations.map((installation) => ({
      installationId: installation.installationId,
      accountLogin: installation.accountLogin,
      repositories:
        first || active.includes(installation.installationId)
          ? (installation.repositories?.map(({ fullName }) => ({ fullName })) ?? null)
          : []
    })),
    defaultBotId: account?.defaultBotId ?? null
  }
}

/** A Discord row names the first linked account, whichever server it is for. */
export function botShareDiscordState(
  state: ConnectorDiscordState,
  sharedBot: Pick<Bot, 'id' | 'discordServers'> | undefined
): ConnectorDiscordState {
  const own = sharedBot ? botDiscordServers(sharedBot).map((server) => server.guildId) : []
  const accounts = own.length > 0 ? state.accounts.slice(0, 1) : []
  return {
    allowed: false,
    canInstall: false,
    accounts: accounts.map((account) => ({
      userId: account.userId,
      username: account.username,
      displayName: account.displayName,
      ...(account.defaultBotId !== undefined
        ? ({
            defaultBotId: onlyShared(account.defaultBotId, sharedBot?.id)
          } satisfies AddedReplyField<ConnectorDiscordUser, 'defaultBotId'>)
        : {})
    })),
    defaultBotId: own.length > 0 ? onlyShared(state.defaultBotId, sharedBot?.id) : null,
    guilds: state.guilds
      .filter((guild) => own.includes(guild.guildId))
      .map((guild) => ({
        guildId: guild.guildId,
        name: guild.name,
        installed: guild.installed,
        joined: guild.joined,
        defaultBotId: onlyShared(guild.defaultBotId, sharedBot?.id),
        ...(guild.defaultBotByUserId
          ? ({
              defaultBotByUserId: Object.fromEntries(
                Object.entries(guild.defaultBotByUserId)
                  .filter(([userId]) => userId === accounts[0]?.userId)
                  .map(([userId, botId]) => [userId, onlyShared(botId, sharedBot?.id)])
              )
            } satisfies AddedReplyField<ConnectorDiscordGuild, 'defaultBotByUserId'>)
          : {}),
        connectedAt: guild.connectedAt
      }))
  }
}

/** Its owner there by name, as Slack's installer is; never Telegram's or Orca's error words. */
export function botShareTelegramState(
  state: ConnectorTelegramState,
  sharedBotId: string
): ConnectorTelegramState {
  return {
    bots: state.bots
      .filter((bot) => bot.botId === sharedBotId)
      .map((bot) => ({
        telegramBotId: bot.telegramBotId,
        botId: bot.botId,
        botUsername: bot.botUsername,
        botName: bot.botName,
        ownerTelegramUserId: bot.ownerTelegramUserId,
        ownerName: bot.ownerName,
        ownerUsername: bot.ownerUsername,
        canReadAllGroupMessages: bot.canReadAllGroupMessages,
        canJoinGroups: bot.canJoinGroups,
        hasTopicsEnabled: bot.hasTopicsEnabled,
        pollState: bot.pollState
      }))
  }
}

/** Never the plugin's words. `setsUp`: whether the viewer may connect accounts. */
export const botSharePluginState = (
  { apps, accounts, failure }: ConnectorPluginState,
  sharedBotId: string,
  setsUp: boolean
): ConnectorPluginState => ({
  apps: setsUp ? apps : [],
  ...(failure ? { failure } : {}),
  accounts: accounts
    .filter(({ botId }) => botId === sharedBotId)
    .map(({ id, botId, state, owner }) => ({ id, botId, state, ...(owner ? { owner } : {}) }))
})

/** With the pairing code: a teammate may finish a setup as the owner does. */
const larkApp = (app: ConnectorLarkAppStatus): ConnectorLarkAppStatus => ({
  appId: app.appId,
  region: app.region,
  botId: app.botId,
  botName: app.botName,
  botOpenId: app.botOpenId,
  tenantName: app.tenantName,
  ownerOpenId: app.ownerOpenId,
  ownerName: app.ownerName,
  groupMsgStatus: app.groupMsgStatus,
  appEnabled: app.appEnabled,
  canSendReplies: app.canSendReplies,
  overQuota: app.overQuota,
  wsState: app.wsState,
  wsFailureReason: app.wsFailureReason,
  // Orca's own words, naming the malformed setting; any other detail is the SDK's.
  wsFailureDetail: app.wsFailureReason === 'config_error' ? app.wsFailureDetail : undefined,
  pairingCode: app.pairingCode,
  lastInboundMessageAt: app.lastInboundMessageAt
})

export function botShareLarkState(
  state: ConnectorLarkState,
  sharedBotId: string,
  /** Whoever sends an app its pairing code becomes its owner, so a Member never gets it. */
  mayPair: boolean
): ConnectorLarkState {
  const apps = state.apps.filter((app) => app.botId === sharedBotId).map(larkApp)
  return { apps: mayPair ? apps : apps.map((app) => ({ ...app, pairingCode: undefined })) }
}

const wecomBotView = (bot: ConnectorWeComBotStatus): ConnectorWeComBotStatus => ({
  wecomBotId: bot.wecomBotId,
  botId: bot.botId,
  botName: bot.botName,
  ownerWeComUserId: bot.ownerWeComUserId,
  ownerName: bot.ownerName,
  connectionState: bot.connectionState
})

export function botShareWeComState(
  state: ConnectorWeComState,
  sharedBotId: string,
  mayPair: boolean
): ConnectorWeComState {
  const bots = state.bots.filter((b) => b.botId === sharedBotId).map(wecomBotView)
  return { bots: mayPair ? bots : bots.map((b) => ({ ...b, pairingCode: undefined })) }
}

const ERROR_CODES: ReadonlySet<string> = new Set([
  ...Object.values(LARK_CONNECT_ERRORS),
  BOT_LARK_OFF,
  BOT_PLUGIN_OFF,
  BOT_TELEGRAM_OFF,
  BOT_TELEGRAM_LINK_LIMIT,
  BOT_TELEGRAM_NOT_CONNECTED,
  BOT_TELEGRAM_TOKEN_IN_USE,
  BOT_TELEGRAM_TOKEN_REJECTED,
  BOT_WECOM_OFF,
  BOT_WECOM_LINK_LIMIT,
  BOT_WECOM_NOT_CONNECTED,
  BOT_WECOM_BOT_ID_IN_USE,
  BOT_WECOM_CONNECT_FAILED,
  BOT_WECOM_CREDENTIALS_REJECTED,
  BOT_WECOM_PAUSED_BY_PEER,
  LOCAL_CONNECTOR_CREDENTIALS_UNREADABLE,
  LOCAL_CONNECTOR_HOST_START_FAILED,
  ...BOT_TEAMS_ERRORS,
  'app_already_linked',
  'app_id_mismatch',
  'app_not_found',
  'bot_not_found',
  'denied',
  'invalid_credentials',
  'invalid_token',
  'pairing_expired',
  'region_mismatch',
  'signed_out'
])

/** Only a code Orca knows passes; other words are the host's, a service's or the SDK's own. */
const errorCode = (error: string): string => (ERROR_CODES.has(error) ? error : 'connect_failed')

const TRIP_ERRORS: ReadonlySet<string> = new Set([...CONNECTOR_CONNECT_ERRORS, 'cancelled'])

/** The same for a Teams sign-in, which a teammate is told the end of. */
export const botShareTeamsTripAnswer = <T>(
  answer: { ok: true; value: T } | { ok: false; error: string }
): { ok: true; value: T } | { ok: false; error: string } =>
  !answer.ok && TRIP_ERRORS.has(answer.error)
    ? { ok: false, error: answer.error }
    : botShareLocalConnectorAnswer(answer)

/** A Telegram, Lark, Teams or plugin call's answer, with its Lark app seen as in the state and no raw error text. */
export function botShareLocalConnectorAnswer<T>(
  answer: { ok: true; value: T } | { ok: false; error: string }
): { ok: true; value: T } | { ok: false; error: string } {
  if (!answer.ok) {
    return { ok: false, error: errorCode(answer.error) }
  }
  if (typeof answer.value !== 'object' || answer.value === null) {
    return answer
  }
  const value: T & { app?: ConnectorLarkAppStatus; error?: string; message?: string } = {
    ...answer.value
  }
  delete value.message
  if (value.app) {
    value.app = larkApp(value.app)
  }
  if (value.error !== undefined) {
    value.error = errorCode(value.error)
  }
  return { ok: true, value }
}

export type TeamsState = { companies: ConnectorBotTeamsCompany[] }

/** `cloudOrigin`: the cloud this computer asks, which an admin's page may lead back to. */
export function botShareTeamsState(state: TeamsState, cloudOrigin?: string): TeamsState {
  const origins = [DEFAULT_CONNECTOR_ORIGIN, ...(cloudOrigin ? [cloudOrigin] : [])]
  return {
    companies: state.companies.map((company) => {
      const { companyId, state, since, actionUrl, unreadableTeams, needsOwner } = company
      const page = actionUrl ? publicTeamsPage(actionUrl, company, origins) : null
      return {
        companyId,
        state,
        since,
        ...(page ? { actionUrl: page } : {}),
        ...(unreadableTeams
          ? { unreadableTeams: unreadableTeams.map(({ id, name }) => ({ id, name })) }
          : {}),
        ...(needsOwner ? { needsOwner } : {})
      }
    })
  }
}

/** An account by its label and which services work: not the app it signed in through, Google's own
 *  words, or a link to turn an API on (both name the owner's Cloud project). */
function googleAccount(account: GoogleAccountView): GoogleAccountView {
  return {
    email: account.email,
    status: account.status,
    services: account.services.map((service) => ({
      service: service.service,
      state: service.state
    })),
    checkedAt: account.checkedAt,
    connectedAt: account.connectedAt
  }
}

/** Read as the shared agent itself reads it (only its accounts), without the app's identity or key. */
export function botShareGoogleStatus(view: GoogleStatusView, sharedBot: Bot): GoogleStatusView {
  return {
    client: view.client ? { clientId: '', source: view.client.source, savedAt: 0 } : null,
    accounts: view.accounts.map(googleAccount),
    defaultAccount: view.defaultAccount,
    bots: view.bots
      .filter((bot) => bot.id === sharedBot.id)
      .map((bot) => ({ id: bot.id, name: bot.name, accounts: bot.accounts?.slice() }))
  }
}

export function botShareComposioStatus(status: ComposioStatus): ComposioStatus {
  return {
    key: status.key,
    limit: status.limit ? { retryAt: status.limit.retryAt } : null,
    added: status.added
  }
}

function toolSignIn(signIn: BotToolSignInStatus): BotToolSignInStatus {
  return signIn.state === 'signed-in'
    ? { state: 'signed-in', limited: signIn.limited }
    : { state: signIn.state, problem: signIn.problem }
}

/** A tool by name and sign-in state: its URL or command line may carry a key. */
function ownTool(tool: BotOwnTool): BotOwnTool {
  return {
    name: tool.name,
    detail: '',
    remote: tool.remote,
    signIn: tool.signIn ? toolSignIn(tool.signIn) : undefined
  }
}

export function botShareTools(tools: BotTools): BotTools {
  return {
    agent: tools.agent,
    own: tools.own.map(ownTool),
    inherited: tools.inherited.map((tool) => ({ name: tool.name, plugin: tool.plugin })),
    hostMcpServers: tools.hostMcpServers
  }
}

/** Which tools need a sign-in or fail, by kind: the host's words may quote a tool's URL or command. */
export function botShareToolProblems(
  problems: Readonly<Record<string, BotToolProblem>>
): Record<string, BotToolProblem> {
  return Object.fromEntries(
    Object.entries(problems).map(([name, problem]) => [name, { kind: problem.kind }])
  )
}

/** The apps it signed in to and as whom, without any sign-in still under way (its link). */
export function botShareComposioConnections(answer: ComposioConnections): ComposioConnections {
  return {
    connections: answer.connections.map((connection) => ({
      id: connection.id,
      app: connection.app,
      name: connection.name,
      status: connection.status,
      label: connection.label
    })),
    pending: []
  }
}

/** A cloud answer with its value seen through `view`; a refusal passes as it came. */
export function viewedAnswer<T>(
  answer: { ok: true; value: T } | { ok: false; error: string },
  view: ((value: T) => T) | undefined
): { ok: true; value: T } | { ok: false; error: string } {
  return answer.ok && view ? { ok: true, value: view(answer.value) } : answer
}
