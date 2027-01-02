// What a teammate's share connection sees through each method that names nothing, and through the reads
// of the shared bot that show less to them: the one place that decides it, so no handler hides details
// its own way.
import { botAccountDisplayName, type BotHomeOf } from '../../../shared/bots/chats/bot-home-of'
import { getOrcaServerSignIn } from '../../orca-profiles/orca-server-sign-in-slot'
import type { Bot } from '../../../shared/bot-types'
import { botRosterFields, type BotRosterEntry } from '../../../shared/bot-roster'
import type { BotShareScopedMethod } from '../../../shared/bots/sharing/bot-share-rpc-methods'
import type { RuntimeStatus } from '../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RpcContext } from '../../runtime/rpc/core'
import type { HostBotAgentChoices } from '../../runtime/rpc/methods/bots/roster/agent-choices'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { nameForMember, readsNoAddresses } from './name-for-bot'
import { botShareListedBots, type BotShareViewerRole } from './bot-share-access'
import type { BotShareRoles } from './bot-share-roles'
import { actingShareScopeOf } from './teammate-view-caller'
import {
  teammateMayChangeBot,
  type BotShareCallerScope
} from '../../runtime/rpc/callers/rpc-caller-scope'
import { botShareReachesSession, botShareScopeOf } from './bot-share-chats'
import { isWorkOf, workPersonOfSession } from './work-person'
import { isInChatSharedWith } from './bot-chat-shares'
import type { BotToolProblem, BotTools } from '../../../shared/bot-tools'
import type { BotActivityRead } from '../../../shared/bots/work/bot-activity-schema'
import type { AutomationListResult } from '#shared/automations/ownership/automation-list-scope'
import { readBotShareActivity } from './bot-share-activity'
import { teammateAutomationList } from './teammate-automations'
import type { ConnectorLinearState } from '../../../shared/connector-bot-linear-contract'
import type { ConnectorGitHubState } from '../../../shared/connector-bot-github-contract'
import type { ConnectorDiscordState } from '../../../shared/connector-bot-discord-contract'
import type { ConnectorTelegramState } from '#shared/connector-bot-telegram-contract'
import type { ConnectorPluginState } from '#shared/connector-bot-plugin-contract'
import type { ConnectorLarkState } from '#shared/connector-bot-lark-contract'
import type { GoogleStatusView } from '../../../shared/google/google-connect-types'
import type { ConnectorBotSlackStateResponse } from '../../../shared/connector-bot-slack-contract'
import type { ComposioConnections, ComposioStatus } from '../../../shared/composio/composio-apps'
import type { TeamsOffered } from '#shared/connector-bot-teams-contract'
import { takesTeamsTeammateSetup } from '#shared/connector-cloud-features'
import {
  botShareComposioConnections,
  botShareComposioStatus,
  botShareSlackState,
  botShareDiscordState,
  botShareGitHubState,
  botShareGoogleStatus,
  botShareLarkState,
  botShareLinearState,
  botSharePluginState,
  botShareTeamsState,
  botShareTelegramState,
  botShareToolProblems,
  botShareTools,
  withoutGoogleAddresses,
  type TeamsState
} from './bot-share-connector-views'

type EveryScopedMethod<T extends Record<BotShareScopedMethod, unknown>> = T

type BotShareScopedView = EveryScopedMethod<{
  'bots.list': (bots: readonly Bot[]) => Bot[]
  'bots.roster': () => BotRosterEntry[]
  /** The shared agent's chats and work, as its reader's (their own, or the owner's on a view of his). */
  'bots.chats.own': {
    botIds: [string]
    reader: BotHomeOf
  }
  /** The agents the owner's + menu offers for a new chat; not those New bot offers. */
  'bots.agentChoices': (choices: HostBotAgentChoices) => Pick<HostBotAgentChoices, 'newChatAgents'>
  /** By session id: any chat of the shared agent. */
  'agentSession.subscribeStatus': (sessionId: string) => boolean
  /** By session id: the teammate's own chats on the shared agent, never on a view of someone else's. */
  'agentSession.subscribeTurnCompletions': (
    sessionId: string,
    inScope?: (sessionId: string) => boolean
  ) => boolean
  /** The protocol and capabilities a teammate's Orca checks; nothing of the owner's computer. */
  'status.get': (status: RuntimeStatus) => RuntimeStatus
  /** The shared bot's Linear workspaces, without install links or other agents' ids. */
  'bots.linear.state': (state: ConnectorLinearState) => ConnectorLinearState
  /** The shared bot's GitHub orgs, each with the one login its row names. */
  'bots.github.state': (state: ConnectorGitHubState) => ConnectorGitHubState
  /** The shared bot's Discord servers, and the one account their rows name. */
  'bots.discord.state': (state: ConnectorDiscordState) => ConnectorDiscordState
  /** This computer's Telegram and Feishu/Lark links, kept to the shared agent's. */
  'bots.telegram.state': (state: ConnectorTelegramState) => ConnectorTelegramState
  'bots.lark.state': (state: ConnectorLarkState) => ConnectorLarkState
  'bots.plugin.state': (state: ConnectorPluginState) => ConnectorPluginState
  /** Whether the owner's cloud takes a teammate's Teams setup. */
  'bots.teams.offered': (features: ReadonlySet<string>) => TeamsOffered
  /** Read as the shared bot reads it (its own accounts), without the app's key; `view` strips the rest. */
  'google.status': { bot: Bot | null; view: (view: GoogleStatusView) => GoogleStatusView }
  /** The automations they made on the shared agent. */
  'automation.list': (listed: AutomationListResult) => AutomationListResult
  'automation.listMetadata': (listed: AutomationListResult) => AutomationListResult
  /** By bot: the teammate's own Activity, built from their chats and automations alone. */
  'bots.activity': () => Promise<BotActivityRead>
  /** By bot: the shared bot's Slack and Composio, read as their allowlisted views. */
  'bots.slack.state': (state: ConnectorBotSlackStateResponse) => ConnectorBotSlackStateResponse
  'bots.teams.state': (state: TeamsState) => TeamsState
  'bots.composio.status': (status: ComposioStatus) => ComposioStatus
  /** By bot: the shared bot's tools by name, never their URL or command line. */
  'bots.tools.list': (tools: BotTools) => BotTools
  'bots.tools.problems': (
    problems: Readonly<Record<string, BotToolProblem>>
  ) => Record<string, BotToolProblem>
  'bots.composio.connections': (connections: ComposioConnections) => ComposioConnections
}>

/** The owner as this host's Orca sign-in names them to a teammate: display name, else email;
 *  null when signed out or neither is set. */
export function hostOwnerName(): string | null {
  const account = getOrcaServerSignIn()?.status()
  return account?.state === 'signed-in' ? botAccountDisplayName(account) : null
}

/** On a team's bot, only its owner sets up the chat apps this computer signs in to itself. */
export const onlyOwnerConnects = (
  shareRoles: Pick<BotShareRoles, 'onlyOwnerConnects'>,
  scope: BotShareCallerScope
): boolean => actingShareScopeOf(scope) !== null && shareRoles.onlyOwnerConnects(scope.botId)

/** The owner's default alone, never the arguments saved beside it. */
function newChatPermission(runtime: OrcaRuntimeService): BotShareViewerRole['agentPermission'] {
  const saved = runtime.parts.commands.clientSettings.getAgentLaunch().agentPermission
  return saved && { default: saved.default, overrides: saved.overrides }
}

/** The viewer's own role, theirs on a view of someone else's workspace too, and whom a Member asks. */
function botShareViewerRole(
  runtime: OrcaRuntimeService,
  scope: BotShareCallerScope,
  ownerName: string | null
): BotShareViewerRole {
  const { shareRoles } = runtime.parts.bots.records
  const viewer = actingShareScopeOf(scope)
  const role = viewer ? shareRoles.roleOf(viewer) : undefined
  return {
    ...(role ? { role } : {}),
    ...(onlyOwnerConnects(shareRoles, scope) ? { ownerConnects: true } : {}),
    ...(role === 'member' ? { admins: shareRoles.adminNames(scope.botId, ownerName) } : {}),
    ...(teammateMayChangeBot(scope) ? { agentPermission: newChatPermission(runtime) } : {})
  }
}

/** The teammate's view, or null for any other caller (who sees the handler's full answer). */
export function botShareScopedView(
  context: Pick<RpcContext, 'callerScope' | 'runtime'>
): BotShareScopedView | null {
  const scope = botShareScopeOf(context)
  if (!scope) {
    return null
  }
  const { runtime } = context
  const sharedBot = (): Bot | undefined =>
    runtime.parts.bots.records.list().find((bot) => bot.id === scope.botId)
  const connectsHere = () =>
    scope.member !== true && !onlyOwnerConnects(runtime.parts.bots.records.shareRoles, scope)
  /** A name as this person may read it. */
  const nameFor = (name: string | undefined): string | undefined =>
    readsNoAddresses(scope) ? (nameForMember(name) ?? undefined) : name
  const visibleAutomations = (listed: AutomationListResult) =>
    teammateAutomationList(
      scope,
      listed,
      runtime.parts.bots.records.shareRoles.hasMembers(scope.botId)
    )
  return {
    'bots.list': (bots) => {
      const ownerName = hostOwnerName()
      return botShareListedBots(
        bots,
        scope,
        ownerName,
        botShareViewerRole(runtime, scope, ownerName),
        runtime.parts.bots.records.shareRoles.teamOf(scope.botId)
      )
    },
    // Built from the listed bot, so it links nowhere and reads no SOUL.md, chats or other computers.
    'bots.roster': () =>
      botShareListedBots(runtime.parts.bots.records.list(), scope).map((bot) => ({
        ...botRosterFields(bot),
        specialty: null
      })),
    'bots.chats.own': {
      botIds: [scope.botId],
      reader: scope.viewsOwnerList ? 'owner' : { accountId: scope.accountId }
    },
    'bots.agentChoices': ({ newChatAgents }) => ({ newChatAgents }),
    'agentSession.subscribeStatus': (sessionId) =>
      botShareReachesSession(runtime, scope, sessionId),
    'agentSession.subscribeTurnCompletions': (sessionId, inScope) =>
      !scope.viewedBy &&
      !scope.viewsOwnerList &&
      (inScope ? inScope(sessionId) : botShareReachesSession(runtime, scope, sessionId)) &&
      (isWorkOf(workPersonOfSession(runtime, sessionId), { accountId: scope.accountId }) ||
        isInChatSharedWith(runtime, sessionId, scope.accountId)),
    'status.get': botShareStatus,
    'bots.linear.state': (state) => {
      const shown = botShareLinearState(state, sharedBot())
      return readsNoAddresses(scope)
        ? {
            ...shown,
            workspaces: shown.workspaces.map((workspace) => ({
              ...workspace,
              userName: nameForMember(workspace.userName) ?? ''
            }))
          }
        : shown
    },
    'bots.github.state': (state) => botShareGitHubState(state, sharedBot()),
    'bots.discord.state': (state) => {
      const shown = botShareDiscordState(state, sharedBot())
      const accounts = shown.accounts.map((account) => ({
        ...account,
        displayName: nameFor(account.displayName) ?? ''
      }))
      return { ...shown, accounts }
    },
    'bots.telegram.state': (state) => {
      const { bots } = botShareTelegramState(state, scope.botId)
      return { bots: bots.map((bot) => ({ ...bot, ownerName: nameFor(bot.ownerName) })) }
    },
    'bots.lark.state': (state) => {
      const { apps } = botShareLarkState(state, scope.botId, connectsHere())
      return { apps: apps.map((app) => ({ ...app, ownerName: nameFor(app.ownerName) })) }
    },
    'bots.plugin.state': (state) => {
      const shown = botSharePluginState(state, scope.botId, connectsHere())
      const accounts = shown.accounts.map(({ owner, ...account }) => ({
        ...account,
        // Some apps use the mail address as the id as well.
        ...(owner ? { owner: { id: nameFor(owner.id) ?? '', name: nameFor(owner.name) } } : {})
      }))
      return { ...shown, accounts }
    },
    'bots.teams.offered': (features) =>
      takesTeamsTeammateSetup(features) ? {} : { ownerSetsUp: true },
    'google.status': sharedGoogleStatus(runtime.parts.bots.records.list(), scope),
    'automation.list': visibleAutomations,
    'automation.listMetadata': visibleAutomations,
    'bots.activity': () => readBotShareActivity(runtime, scope),
    'bots.slack.state': (state) => botShareSlackState(state, nameFor),
    'bots.teams.state': (state) =>
      botShareTeamsState(state, runtime.parts.bots.getConnectorCloud()?.origin()),
    'bots.composio.status': botShareComposioStatus,
    'bots.tools.list': botShareTools,
    'bots.tools.problems': botShareToolProblems,
    'bots.composio.connections': (answer) => {
      const shown = botShareComposioConnections(answer)
      return readsNoAddresses(scope)
        ? {
            ...shown,
            connections: shown.connections.map((connection) => ({
              ...connection,
              label: nameForMember(connection.label)
            }))
          }
        : shown
    }
  }
}

function sharedGoogleStatus(
  bots: readonly Bot[],
  scope: BotShareCallerScope
): BotShareScopedView['google.status'] {
  const bot = bots.find((entry) => entry.id === scope.botId) ?? null
  const shown = (view: GoogleStatusView) => (bot ? botShareGoogleStatus(view, bot) : view)
  return {
    bot,
    view: (view) => (readsNoAddresses(scope) ? withoutGoogleAddresses(shown(view)) : shown(view))
  }
}

/** Each must be passed on, even when the status lacks it: a teammate's Orca checks them. */
type CheckedByTeammate =
  | 'appVersion'
  | 'capabilities'
  | 'minCompatibleMobileVersion'
  | 'minCompatibleRuntimeClientVersion'
  | 'protocolVersion'
  | 'runtimeProtocolVersion'

function botShareStatus(status: RuntimeStatus): RuntimeStatus & Record<CheckedByTeammate, unknown> {
  return {
    runtimeId: status.runtimeId,
    rendererGraphEpoch: status.rendererGraphEpoch,
    graphStatus: status.graphStatus,
    authoritativeWindowId: null,
    liveTabCount: 0,
    liveLeafCount: 0,
    runtimeProtocolVersion: status.runtimeProtocolVersion,
    minCompatibleRuntimeClientVersion: status.minCompatibleRuntimeClientVersion,
    capabilities: status.capabilities,
    appVersion: status.appVersion,
    protocolVersion: status.protocolVersion,
    minCompatibleMobileVersion: status.minCompatibleMobileVersion
  }
}

/** `bot` as an answer to its change shows it: a teammate's copy, as their list has it, never the
 *  share list and their own Home; and the host's defaults, as each listed bot carries. */
export function changedBotAnswer(
  context: Parameters<typeof botShareScopedView>[0],
  bot: Bot
): { bot: Bot } {
  const shown = botShareScopedView(context)?.['bots.list']([bot])[0] ?? bot
  return {
    bot: { ...shown, workChoiceDefaults: context.runtime.parts.bots.records.workChoices(null) }
  }
}
