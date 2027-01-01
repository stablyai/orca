import type { BotSessionAccounts } from '../../../bots/accounts/bot-session-accounts'
import type { SavedAccountHost } from '../../../saved-accounts/saved-account-providers'
import type { StructuredAgentId } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { AgentModelCatalogService } from '../../../native-chat/agent-model-catalog/agent-model-catalog-service-contract'
import type { AgentUsageLimits } from '../../agent-session/agent-usage-limits-contract'
import type { StructuredAgentLaunchEnvSettings } from '../../agent-session/environment/structured-agent-launch-env'
import type { StructuredAgentSessionHostRequest } from '../../agent-session/installation/structured-agent-session-runtime'
import type { RuntimeBots } from '../../agent-session/runtime-bots-contract'
import type { PaneAgents } from '../../agent-session/status/pane-agents-contract'
import type { RuntimeCommands } from '../../construction/runtime-commands-contract'
import type { RuntimeHost } from '../../construction/runtime-host-contract'
import type { RuntimeEvents } from '../../events/runtime-events-contract'
import type { AutomationChatSupport } from '../../integrations/automations/runtime-automation-default-surface'
import type { AgentMail } from '../../orchestration/mailbox/agent-mail-contract'
import type { RuntimeOrchestration } from '../../orchestration/runtime-orchestration-contract'
import type { AgentWorkers } from '../../orchestration/workers/agent-workers-contract'
import type { Late } from '../../parts/late'
import type { TerminalQueries } from '../../terminal/query/terminal-queries-contract'
import type { TerminalRecords } from '../../terminal/records/terminal-records-contract'
import type { WorkspaceLookups } from '../../workspaces/catalog/workspace-lookups-contract'
import type { ChatTabs } from './chat-tabs-contract'
import type { Threads } from '../../threads/threads-contract'
import type { StructuredAgentAccountHomes } from './structured-session-account-home'
import type { StructuredSessionCliWriterGuard } from './structured-session-cli-writer-guard'
import type { StructuredSessionCreates } from './structured-session-creates'
import type { StructuredSessionLocations } from './structured-session-locations'

/** Starts the structured chat host and answers what an agent supports. */
export type StructuredChatHost = {
  readonly structuredSessionLocations: StructuredSessionLocations
  readonly structuredAccountHomes: StructuredAgentAccountHomes
  readonly cliWriterGuard: StructuredSessionCliWriterGuard
  /** The accounts this host saves, and the one a bot's owner chose for each session. */
  readonly savedAccountHost: SavedAccountHost
  readonly botSessionAccounts: BotSessionAccounts

  /** Apply the host-owning desktop's account overlay to configured agent environment. */
  structuredAgentLaunchEnv(
    agent: StructuredAgentId,
    settings: Partial<StructuredAgentLaunchEnvSettings>
  ): Record<string, string>
  structuredAgentModelCatalog(): Promise<AgentModelCatalogService | undefined>
  resolveStructuredAgentAccountHome: StructuredAgentAccountHomes['resolve']
  /** Defer host creation until profile paths are final and chat is used; reuse an admission-opened record store. */
  ensureStructuredAgentSessionHost(request?: StructuredAgentSessionHostRequest): Promise<void>
  getStructuredAgentSessionCreateSupport: StructuredSessionCreates['support']
  supportsAutomationChat: AutomationChatSupport
}

/** A runtime that can start the chat host, for helpers that need no more of it. */
export type ChatHostRuntime = {
  parts: { chatHost: Pick<StructuredChatHost, 'ensureStructuredAgentSessionHost'> }
}

export type StructuredChatHostDeps = {
  host: RuntimeHost
  orchestration: RuntimeOrchestration
  records: TerminalRecords
  catalog: WorkspaceLookups
  events: RuntimeEvents
  agents: PaneAgents
  bots: RuntimeBots
  mail: AgentMail
  queries: TerminalQueries

  chats: Late<
    ChatTabs,
    | 'refreshStructuredConversationTabTitle'
    | 'structuredAgentSessionLaunchContinuation'
    | 'teammateHomeBots'
    | 'teammateListsChat'
  >
  commands: Late<RuntimeCommands, 'resolveRuntimeFileTarget' | 'startPullRequestWatches'>
  workers: Late<
    AgentWorkers,
    'chatWorkerModelWait' | 'workerAutoReleaseActivity' | 'workerTurnStopReportDeps'
  >
  usageLimits: Late<AgentUsageLimits, 'usageLimitAutoContinueHostDeps'>
  threads: Late<Threads, 'chatTabHidden'>
}
