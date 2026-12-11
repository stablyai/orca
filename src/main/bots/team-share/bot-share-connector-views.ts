// What a teammate reads of the shared agent's connectors: which ones it has, where, and whether they
// work. Each view is built field by field from an allowlist, never by trimming the owner's answer, so a
// field the cloud or host adds later never reaches a teammate unread. No secret, app id, install or
// sign-in link, or other agent's id is on any list.
import type { Bot } from '../../../shared/bot-types'
import {
  isBotToolIconName,
  type BotOwnTool,
  type BotToolDetails,
  type BotToolMaskedSecret,
  type BotToolProblem,
  type BotTools
} from '../../../shared/bot-tools'
import type { BotToolSignInStatus } from '../../../shared/bot-tool-sign-in'
import type { ComposioConnections, ComposioStatus } from '../../../shared/composio/composio-apps'
import type {
  ConnectorBotSlackState,
  ConnectorBotSlackStateResponse
} from '../../../shared/connector-bot-slack-contract'
import type { ConnectorLinearState } from '../../../shared/connector-bot-linear-contract'
import type { ConnectorGitHubState } from '../../../shared/connector-bot-github-contract'
import type { ConnectorDiscordState } from '../../../shared/connector-bot-discord-contract'
import type {
  GoogleAccountView,
  GoogleStatusView
} from '../../../shared/google/google-connect-types'

/** Another agent's id reads as none, so a teammate never learns of the owner's other agents. */
const onlyShared = (botId: string | null, sharedBotId: string): string | null =>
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
  return { ...slackState(state), ...(state.teams ? { teams: state.teams.map(slackState) } : {}) }
}

export function botShareLinearState(
  state: ConnectorLinearState,
  sharedBotId: string
): ConnectorLinearState {
  return {
    installUrl: '',
    workspaces: state.workspaces.map((workspace) => ({
      workspaceId: workspace.workspaceId,
      name: workspace.name,
      urlKey: workspace.urlKey,
      installed: workspace.installed,
      userId: workspace.userId,
      userName: workspace.userName,
      defaultBotId: onlyShared(workspace.defaultBotId, sharedBotId)
    }))
  }
}

export function botShareGitHubState(
  state: ConnectorGitHubState,
  sharedBotId: string
): ConnectorGitHubState {
  return {
    installUrl: '',
    account: state.account ? { userId: state.account.userId, login: state.account.login } : null,
    ...(state.accounts
      ? {
          accounts: state.accounts.map((account) => ({
            userId: account.userId,
            login: account.login,
            installations: [...account.installations],
            defaultBotId: onlyShared(account.defaultBotId, sharedBotId)
          }))
        }
      : {}),
    installations: state.installations.map((installation) => ({
      installationId: installation.installationId,
      accountLogin: installation.accountLogin,
      repositories:
        installation.repositories?.map((repository) => ({ fullName: repository.fullName })) ?? null
    })),
    defaultBotId: onlyShared(state.defaultBotId, sharedBotId)
  }
}

export function botShareDiscordState(
  state: ConnectorDiscordState,
  sharedBotId: string
): ConnectorDiscordState {
  return {
    allowed: false,
    canInstall: false,
    accounts: state.accounts.map((account) => ({
      userId: account.userId,
      username: account.username,
      displayName: account.displayName,
      ...(account.defaultBotId !== undefined
        ? { defaultBotId: onlyShared(account.defaultBotId, sharedBotId) }
        : {})
    })),
    defaultBotId: onlyShared(state.defaultBotId, sharedBotId),
    guilds: state.guilds.map((guild) => ({
      guildId: guild.guildId,
      name: guild.name,
      installed: guild.installed,
      joined: guild.joined,
      defaultBotId: onlyShared(guild.defaultBotId, sharedBotId),
      ...(guild.defaultBotByUserId
        ? {
            defaultBotByUserId: Object.fromEntries(
              Object.entries(guild.defaultBotByUserId).map(([userId, botId]) => [
                userId,
                onlyShared(botId, sharedBotId)
              ])
            )
          }
        : {}),
      connectedAt: guild.connectedAt
    }))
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
export function botShareOwnTool(tool: BotOwnTool): BotOwnTool {
  return {
    name: tool.name,
    detail: '',
    remote: tool.remote,
    ...(tool.icon && isBotToolIconName(tool.icon) ? { icon: tool.icon } : {}),
    signIn: tool.signIn ? toolSignIn(tool.signIn) : undefined
  }
}

const maskedSecrets = (rows: readonly BotToolMaskedSecret[]): BotToolMaskedSecret[] =>
  rows.map((row) => ({ key: row.key, configured: row.configured }))

/** A tool's editor details without URL icons, so a teammate never reads a private icon URL. */
export function botShareToolDetails(details: BotToolDetails): BotToolDetails {
  const { server } = details
  const icon = server.icon && isBotToolIconName(server.icon) ? { icon: server.icon } : {}
  return {
    version: details.version,
    server:
      'url' in server
        ? {
            name: server.name,
            ...icon,
            url: server.url,
            transport: server.transport,
            headers: maskedSecrets(server.headers)
          }
        : {
            name: server.name,
            ...icon,
            command: server.command,
            args: [...server.args],
            env: maskedSecrets(server.env)
          }
  }
}

export function botShareTools(tools: BotTools): BotTools {
  return {
    agent: tools.agent,
    own: tools.own.map(botShareOwnTool),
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
