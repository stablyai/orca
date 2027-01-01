import type { BotSessionAccounts } from '../../../bots/accounts/bot-session-accounts'
import type { SavedAccountHost } from '../../../saved-accounts/saved-account-providers'
import type { AccountMove } from '../../../native-chat/agent-session-wire/host/structured-agent-session-account-move-transition'
import type { StructuredAgentId } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { AgentModelCatalogService } from '../../../native-chat/agent-model-catalog/agent-model-catalog-service-contract'
import type { StructuredAgentCliSourceRoute } from '../../../native-chat/conversation-adoption/structured-agent-cli-source'
import {
  structuredAgentLaunchEnv,
  type StructuredAgentLaunchEnvSettings
} from '../../agent-session/environment/structured-agent-launch-env'
import type { StructuredAgentSessionHostRequest } from '../../agent-session/installation/structured-agent-session-runtime'
import { structuredAgentCreateSupportAt } from '../../agent-session/launch/structured-agent-create-support-at'
import { ensureStructuredAgentModelCatalogOwner } from '../../agent-session/model-catalog/structured-agent-model-catalog-wiring'
import type { RuntimeAutomationTarget } from '../../integrations/automations/runtime-automation-target'
import { ChatWorkerRuntimeEvents } from '../../orchestration/workers/turn-stops/chat-worker-runtime-events'
import { agentModelCatalogDeps } from './agent-model-catalog-deps'
import { SelectedCodexHomeForChat } from './selected-codex-home-for-chat'
import { startStructuredChatHost } from './start-structured-chat-host'
import type { StructuredChatHost, StructuredChatHostDeps } from './structured-chat-host-contract'
import { structuredBotSessionAccounts } from './structured-bot-session-accounts'
import { StructuredAgentAccountHomes } from './structured-session-account-home'
import { StructuredSessionCliWriterGuard } from './structured-session-cli-writer-guard'
import { StructuredSessionCreates } from './structured-session-creates'
import { StructuredSessionLocations } from './structured-session-locations'
import { StructuredSessionResumeCheck } from './structured-session-resume-check'

export class StructuredChatHostPart implements StructuredChatHost {
  readonly structuredSessionLocations = new StructuredSessionLocations({
    getStore: () => this.deps.host.store,
    requireStore: () => this.deps.host.requireStore(),
    resolveFileTarget: (selector) => this.deps.commands().resolveRuntimeFileTarget(selector)
  })

  readonly savedAccountHost: SavedAccountHost = {
    settings: () => this.deps.host.requireStore().getSettings(),
    launchEnv: (agent) =>
      this.structuredAgentLaunchEnv(agent, this.deps.host.requireStore().getSettings())
  }

  readonly structuredAccountHomes = new StructuredAgentAccountHomes({
    getAccounts: () => this.deps.host.accounts,
    getCodexLaunchPreparer: () => this.deps.host.inputs.prepareCodexStructuredLaunch,
    getCodexLaunchHomeReader: () => this.deps.host.inputs.resolveCodexStructuredLaunchHome,
    requireStore: () => this.deps.host.requireStore(),
    launchEnv: (agent, settings) => this.structuredAgentLaunchEnv(agent, settings),
    resolveWorktreePath: (selector) => this.worktreePathOf(selector),
    chosenAccounts: () => this.botSessionAccounts
  })

  readonly cliWriterGuard = new StructuredSessionCliWriterGuard({
    getAgentProviderSessionRows: () => this.deps.agents.getAgentProviderSessionRows(),
    readHookCliWriterObservation: (row) =>
      this.deps.host.inputs.readHookCliWriterObservation?.(row) ?? null,
    createTerminalIdentityReadContext: () => this.deps.records.createTerminalIdentityReadContext(),
    getPtyForPane: (paneKey, context) => this.deps.records.getPtyRecordForPaneKey(paneKey, context),
    getExistingOrchestrationDb: () => this.deps.orchestration.getExistingOrchestrationDb(),
    issuePtyHandle: (pty, context) => this.deps.records.issuePtyHandle(pty, context),
    getHandleForPane: (paneKey) => this.deps.records.getTerminalHandleForPaneKey(paneKey),
    getProcessIncarnation: (handle, context) =>
      this.deps.records.getTerminalProcessIncarnation(handle, context)
  })

  readonly structuredResumeCheck = new StructuredSessionResumeCheck({
    requireStore: () => this.deps.host.requireStore(),
    prepareHostAgentLaunch: (agent) => this.deps.host.accounts.prepareHostAgentLaunch(agent),
    resolveWorkspacePath: (selector) => this.worktreePathOf(selector),
    getLaunchEnv: (...args) => this.structuredAgentLaunchEnv(...args),
    resolveLocation: (...args) => this.structuredSessionLocations.resolve(...args),
    getAccountHomeResolver: (...args) => this.structuredAccountHomes.resolverFor(...args),
    getAgentProviderSessionRows: () => this.deps.agents.getAgentProviderSessionRows()
  })

  private readonly structuredSessionCreates = new StructuredSessionCreates({
    workspaces: {
      locations: this.structuredSessionLocations,
      requireStore: () => this.deps.host.requireStore(),
      resolveFileTarget: (selector) => this.deps.commands().resolveRuntimeFileTarget(selector),
      resolveRepo: (selector) => this.deps.catalog.resolveRepoSelector(selector)
    },
    accounts: {
      homes: this.structuredAccountHomes,
      prepareLaunch: (agent) => this.deps.host.accounts.prepareHostAgentLaunch(agent),
      launchEnv: (...args) => this.structuredAgentLaunchEnv(...args),
      chosen: (session) => this.botSessionAccounts.resolve(session)
    },
    cliWriterGuard: this.cliWriterGuard,
    cliSources: {
      rows: () => this.deps.agents.getAgentProviderSessionRows(),
      routeOf: (source) => this.getStructuredAgentCliSourceRoute(source)
    },
    getCodexResumePreparer: () => this.deps.host.inputs.prepareAiVaultSessionResume
  })

  private readonly selectedCodexHomeForChat = new SelectedCodexHomeForChat({
    getAccounts: () => this.deps.host.accounts,
    getCodexLaunchPreparer: () => this.deps.host.inputs.prepareCodexStructuredLaunch,
    getCodexLaunchHomeReader: () => this.deps.host.inputs.resolveCodexStructuredLaunchHome,
    requireStore: () => this.deps.host.requireStore()
  })

  private readonly chatWorkerEvents = new ChatWorkerRuntimeEvents({
    getTurnStopReportDeps: () => this.deps.workers().workerTurnStopReportDeps,
    getRuntimeId: () => this.deps.host.runtimeId,
    botRequestFailed: (failure) => this.deps.bots.botSessions.requestFailed(failure)
  })

  readonly beginChatWorkerMove = (input: AccountMove) => {
    this.deps.orchestration.getExistingOrchestrationDb()
    return this.chatWorkerEvents.beginChatWorkerMove(input)
  }

  readonly botSessionAccounts: BotSessionAccounts

  constructor(private readonly deps: StructuredChatHostDeps) {
    this.botSessionAccounts = structuredBotSessionAccounts(deps, this.savedAccountHost)
  }

  ensureStructuredAgentSessionHost(request?: StructuredAgentSessionHostRequest): Promise<void> {
    return startStructuredChatHost(this.deps, this.hostOwner(), request)
  }

  async structuredAgentModelCatalog(): Promise<AgentModelCatalogService | undefined> {
    const owner = await ensureStructuredAgentModelCatalogOwner(
      agentModelCatalogDeps(this.deps, this.hostOwner())
    )
    return owner.modelCatalog
  }

  structuredAgentLaunchEnv(
    agent: StructuredAgentId,
    settings: Partial<StructuredAgentLaunchEnvSettings>
  ): Record<string, string> {
    return structuredAgentLaunchEnv(
      agent,
      settings,
      this.deps.host.accounts.hostLaunchEnvFor(agent)
    )
  }

  resolveStructuredAgentAccountHome(
    ...args: Parameters<StructuredAgentAccountHomes['resolve']>
  ): ReturnType<StructuredAgentAccountHomes['resolve']> {
    return this.structuredAccountHomes.resolve(...args)
  }

  getStructuredAgentSessionCreateSupport(
    ...args: Parameters<StructuredSessionCreates['support']>
  ): ReturnType<StructuredSessionCreates['support']> {
    return this.structuredSessionCreates.support(...args)
  }

  structuredAgentSessionLaunchSeedOptions(
    ...args: Parameters<StructuredSessionCreates['launchSeedOptions']>
  ): Record<string, string> | undefined {
    return this.structuredSessionCreates.launchSeedOptions(...args)
  }

  resolveStructuredAgentSessionCreateIntent(
    ...args: Parameters<StructuredSessionCreates['resolveIntent']>
  ): ReturnType<StructuredSessionCreates['resolveIntent']> {
    return this.structuredSessionCreates.resolveIntent(...args)
  }

  async supportsAutomationChat(
    { repo, workspace }: RuntimeAutomationTarget,
    agent: string
  ): Promise<boolean> {
    if (!repo) {
      return false
    }
    const support = await structuredAgentCreateSupportAt({
      agent,
      runtime: this.deps.host,
      location: this.structuredSessionLocations.ofRepo(repo, workspace),
      workspacePath: async () => workspace?.path ?? repo.path,
      accountHome: () => this.resolveStructuredAgentAccountHome(agent, 'read'),
      requireInstalledChatProgram: true
    })
    return support.supported
  }

  /** Whether a chat can take over the agent session in this pane; only a plain local one can move. */
  getStructuredAgentCliSourceRoute(source: {
    workspaceId: string
    paneKey: string
  }): StructuredAgentCliSourceRoute {
    const pty = this.deps.records.getPtyRecordForPaneKey(source.paneKey)
    if (!pty) {
      return 'unknown'
    }
    const pane = this.deps.queries.resolveTerminalPane(source.paneKey, source.workspaceId)
    if (pane.ptyId !== pty.ptyId || pty.worktreeId !== source.workspaceId) {
      return 'unknown'
    }
    return pty.connectionId ||
      pty.isWsl ||
      pty.wslDistro ||
      pane.executionHostId !== LOCAL_EXECUTION_HOST_ID
      ? 'unsupported'
      : 'native-local'
  }

  private hostOwner(): Parameters<typeof startStructuredChatHost>[1] {
    return {
      cliWriterGuard: this.cliWriterGuard,
      botSessionAccounts: this.botSessionAccounts,
      structuredAccountHomes: this.structuredAccountHomes,
      selectedCodexHomeForChat: this.selectedCodexHomeForChat,
      chatWorkerEvents: this.chatWorkerEvents,
      structuredAgentLaunchEnv: (agent, settings) => this.structuredAgentLaunchEnv(agent, settings)
    }
  }

  private async worktreePathOf(selector: string): Promise<string> {
    return (await this.deps.commands().resolveRuntimeFileTarget(selector)).worktree.path
  }
}
