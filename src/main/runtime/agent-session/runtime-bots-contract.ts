import type { AgentSessionExecutionLocation } from '#shared/agent-session/lifecycle/agent-session-record'
import type { AgentStatusOrchestrationContext } from '#shared/agent-status/contracts/agent-status-types'
import type { AgentJournalTurnOutcome } from '#shared/agent-status/lifecycle/agent-turn-outcome'
import type { Bot, BotAgent } from '#shared/bot-types'
import type { BotWorkspacePlace } from '#shared/bots/work/bot-spawned-agent-mute'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { BotChangeNotices } from '../../bots/core/bot-change-notices'
import type { BotController } from '../../bots/core/bot-controller'
import type { WiredBot } from '../../bots/chats/bot-structured-session-wiring'
import type { BotSessionHooks } from '../../bots/turns/bot-turn-ended'
import type { BotChatTreeIndex } from '../../bots/chat-tree/bot-chat-tree-index'
import type { BotChatTreeWorkerCache } from '../../bots/chat-tree/bot-chat-tree-worker-cache'
import type { PairedBotRosterCache } from '../../bots/hosts/paired-bot-rosters'
import type { runtimeBotItems } from '../../bots/items/runtime-bot-items'
import type { BotLookAroundStore } from '../../bots/look-around/bot-look-around-store'
import type { BotWorkRecord } from '../../bots/work/bot-work-record'
import type { ConnectorCloud } from '../../connector-cloud/connector-cloud'
import type { IMessageHost } from '../../imessage/imessage-host'
import type { AdmittedMessage } from '../../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import type { deferredExternalConversations } from '../construction/deferred-external-conversations'
import type { RuntimeCommands } from '../construction/runtime-commands-contract'
import type { RuntimeHost } from '../construction/runtime-host-contract'
import type { RuntimeEvents } from '../events/runtime-events-contract'
import type { OrchestrationDb } from '../orchestration/db/orchestration-db'
import type { AgentMail } from '../orchestration/mailbox/agent-mail-contract'
import type { QuestionReconciler } from '../orchestration/mailbox/questions/question-reconciler'
import type { QuestionReconcilerInstall } from '../orchestration/mailbox/questions/question-reconciler-install'
import type { RuntimeOrchestration } from '../orchestration/runtime-orchestration-contract'
import type { Late } from '../parts/late'
import type { RuntimeProjects } from '../repositories/runtime-projects-contract'
import type { StructuredChatHost } from '../session-tabs/chat/structured-chat-host-contract'
import type { TerminalInput } from '../terminal/input/terminal-input-contract'
import type { TerminalRecords } from '../terminal/records/terminal-records-contract'
import type { RuntimeWindow } from '../window-ownership/runtime-window-contract'
import type { WorkspaceLookups } from '../workspaces/catalog/workspace-lookups-contract'
import type { WorkspaceRemoval } from '../workspaces/removal/workspace-removal-contract'
import type { BotGroupRoomOfSession } from './lifecycle/structured-agent-session-mobile-attention'
import type { PaneAgents } from './status/pane-agents-contract'

/** The bots, their chats, and the hooks other parts call for them. */
export type RuntimeBots = {
  readonly imessageHost: IMessageHost | null
  readonly records: BotController
  readonly botSessions: BotSessionHooks
  /** Each bot's looks and Up next, on this host. */
  readonly lookAround: BotLookAroundStore
  /** The paired servers' rosters as last read, for an `@` pick and a send that misses here. */
  readonly pairedBotRosters: PairedBotRosterCache
  /** Which worker each bot conversation's code work went to. */
  readonly botWork: BotWorkRecord
  readonly botItems: ReturnType<typeof runtimeBotItems>
  readonly botItemDispatchHolds: {
    writeRevision: () => number
    readHeldDispatches: (dispatchIds: readonly string[]) => Promise<Set<string> | 'unverified'>
  }
  /** Debounced `botsChanged` for clients showing a bot; every source of change calls it. */
  readonly botChangeNotices: BotChangeNotices
  readonly botChatTreeIndex: BotChatTreeIndex | null
  /** Settled workers the chats tree read, kept until their Dispatch's rows change. */
  readonly botChatTreeWorkers: BotChatTreeWorkerCache
  readonly botGroupHomeIds: () => readonly string[]
  readonly externalConversations: ReturnType<typeof deferredExternalConversations>

  /** Each pane's Dispatch, as worktree ps reads it, for bot Activity. */
  agentOrchestrationByPaneKey(): Record<string, AgentStatusOrchestrationContext> | undefined
  notifyProjectBoundBotMcpScopesChanged(): void
  /** The bots on this host's store, read per call. */
  wiredBots(): readonly WiredBot[]
  readBotWorkspacePlace(workspaceId: string, executionHostId?: ExecutionHostId): BotWorkspacePlace
  /** A chat's phone attention: muted by its workspace's filters or its bot's switches, with its group room. */
  botAttentionDeliveryDeps(): {
    isMuted: (
      scope: AgentSessionExecutionLocation,
      news: {
        agentState: 'blocked' | 'done'
        outcome?: AgentJournalTurnOutcome
      }
    ) => boolean
    readBotWorkspacePlace: (scope: AgentSessionExecutionLocation) => BotWorkspacePlace
    readBotGroupRoom: (sessionId: string) => BotGroupRoomOfSession | null
    isBotHome: (workspaceId: string) => boolean
    isOwnerSession: (sessionId: string) => boolean
    repliesInSlack: (id: string) => boolean
    reconcileQuestion: (
      scope: AgentSessionExecutionLocation,
      sessionId: string,
      questionId: string | null
    ) => void
  }
  /** Null in `orca serve` and in builds without cloud auth. */
  getConnectorCloud(): Pick<ConnectorCloud, 'cloudFeatures'> | null
  announceBotWorkerProgress(dispatchId: string): void
  /** The bot whose home a worktree is, or whose home it sits under (its agents work for that bot). */
  botOfWorkspace(worktreeId: string): string | null
  onChatMessageAdmitted(message: AdmittedMessage): void
  agentListChangedBotIds(paneKeys: ReadonlySet<string> | null): string[] | undefined
  /** Null until a database opens. */
  readonly questionReconciler: QuestionReconciler | null
  startQuestionReconciler(db: OrchestrationDb, notices: QuestionReconcilerInstall['notices']): void
  /** Moves a bot's saved tool values out of its folder and Claude's config before its CLI runs. */
  scrubBotToolSecrets(bot: Bot, agent?: BotAgent): Promise<void>
  setBotSessions(hooks: BotSessionHooks): void
  setBotChatTree(index: BotChatTreeIndex): void
}

export type RuntimeBotsDeps = {
  window: RuntimeWindow
  host: RuntimeHost
  orchestration: RuntimeOrchestration
  records: TerminalRecords
  catalog: WorkspaceLookups
  events: RuntimeEvents
  agents: PaneAgents
  input: TerminalInput

  mail: Late<
    AgentMail,
    | 'mailboxTerminals'
    | 'orchestrationMailboxPointerDelivery'
    | 'orchestrationStructuredMailboxPointerDelivery'
    | 'resolveStructuredMailboxTarget'
    | 'restoredMailRedrive'
  >
  chatHost: Late<StructuredChatHost, 'ensureStructuredAgentSessionHost'>
  commands: Late<RuntimeCommands, 'automation' | 'automations'>
  workspaceRemoval: Late<WorkspaceRemoval, 'teammateWorkspaceEnding'>
  projects: Late<RuntimeProjects, 'projectGroups' | 'worktreeLineage'>
}

/** What the runtime service offers its callers from here. */
export const RUNTIME_BOTS_API = [
  'agentOrchestrationByPaneKey',
  'botAccessWatch',
  'botChatTreeIndex',
  'botChatTreeWorkers',
  'botCloudAuth',
  'botItems',
  'botLinkedSkillsFolderOfHome',
  'botShares',
  'botWork',
  'connectorGitHubInstallations',
  'getConnectorCloud',
  'getExternalConversationSeam',
  'getSlackMirror',
  'holdQuestionSession',
  'imessageHost',
  'inAutomationLane',
  'larkHost',
  'larkHostLifecycle',
  'lookAround',
  'markBotThreadSeen',
  'notifyBotAccessRequestsChanged',
  'notifyBotGroupsChanged',
  'notifyBotShareHostKeyReady',
  'notifyBotsChanged',
  'notifyConnectorStatusChanged',
  'notifyProjectBoundBotMcpScopesChanged',
  'notifySharedBotsChanged',
  'onBotShareHostKeyReady',
  'onBotsWritten',
  'onConversationLinked',
  'onConversationUnlinked',
  'pairedBotRosters',
  'phoneAccess',
  'questionReconciler',
  'readBotWorkspacePlace',
  'redriveVerifiedGroupMail',
  'resolveActorBotOwner',
  'serveOrcaProfile',
  'setBotShareClient',
  'setConnectorCloud',
  'telegramHost',
  'telegramHostLifecycle',
  'unsettledBotSessions'
] as const
