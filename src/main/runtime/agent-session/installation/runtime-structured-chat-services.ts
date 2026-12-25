import type { AgentSessionRecordStore } from '../records/agent-session-record-store'
import { StructuredSessionLocations } from '../../session-tabs/chat/structured-session-locations'
import { ModelCatalogWorkspaceFolder } from '../../session-tabs/chat/model-catalog-workspace-folder'
import { WorkspaceChatRecords } from '../../session-tabs/chat/workspace-chat-records'
import { structuredAgentCreateSupportAt } from '../launch/structured-agent-create-support-at'
import type { RuntimeAutomationTarget } from '../../integrations/automations/runtime-automation-target'
import { prepareStructuredWorkspaceAuthority } from '../../session-tabs/chat/structured-workspace-authority'
import type { AgentSessionExecutionLocation } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { OrcaRuntimeWithTransitionGraphReloadToTerminalState } from '../../session-graph/session-graph-authority'
import type { RuntimeWorkspaceCatalog } from '../../workspaces/catalog/workspace-catalog'
import type { RuntimeWorkspaceSelectors } from '../../workspaces/workspace-selectors'
import { hasPersistedStructuredAgentSessionStore as hasPersistedStructuredAgentSessionStoreOnDisk } from '../records/agent-session-record-store-slot'
import { getProfileUserDataPath } from '../../../orca-profiles/profile-storage-paths'
import type { AdmittedMessage } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import type { StructuredAgentCliSourceRoute } from '../../../native-chat/conversation-adoption/structured-agent-cli-source'
import type { EnrichedAgentHookEventPayload } from '../../../agent-hooks/server/server-types'
import type { TerminalLaunchResult } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { RefusedPaneResume } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { StructuredSessionMail } from '../../orchestration/mailbox/routing/structured-session-mail'
import { ChatWorkerRuntimeEvents } from '../../orchestration/workers/turn-stops/chat-worker-runtime-events'
import { SelectedCodexHomeForChat } from '../../session-tabs/chat/selected-codex-home-for-chat'
import { StructuredAgentAccountHomes } from '../../session-tabs/chat/structured-session-account-home'
import { StructuredSessionCliWriterGuard } from '../../session-tabs/chat/structured-session-cli-writer-guard'
import { ConversationInOtherTerminal } from '../../terminal/launch/conversation-in-other-terminal'
import { SavedTerminalLaunchResults } from '../../terminal/launch/saved-terminal-launch-results'
import { mainSurfacesPtysForPane } from '../../terminal/surface/main-terminal-surfaces'
import { RuntimeStructuredAgentHost } from './runtime-structured-agent-host'

/** What the structured-chat host borrows from this runtime's accounts, terminals and Runs. */
export abstract class RuntimeStructuredChatServices extends RuntimeStructuredAgentHost {
  protected abstract resolveFolderWorkspaceSelector(
    ...args: Parameters<
      OrcaRuntimeWithTransitionGraphReloadToTerminalState['resolveFolderWorkspaceSelector']
    >
  ): ReturnType<
    OrcaRuntimeWithTransitionGraphReloadToTerminalState['resolveFolderWorkspaceSelector']
  >

  protected abstract buildResolvedWorktreeForHost(
    ...args: Parameters<RuntimeWorkspaceSelectors['buildResolvedWorktreeForHost']>
  ): ReturnType<RuntimeWorkspaceSelectors['buildResolvedWorktreeForHost']>

  protected abstract listRepoWorktreesForResolution(
    ...args: Parameters<RuntimeWorkspaceCatalog['listRepoWorktreesForResolution']>
  ): ReturnType<RuntimeWorkspaceCatalog['listRepoWorktreesForResolution']>

  readonly structuredSessionLocations = new StructuredSessionLocations({
    getStore: () => this.store,
    requireStore: () => this.requireStore(),
    resolveFileTarget: (selector) => this.resolveRuntimeFileTarget(selector)
  })

  readonly modelCatalogWorkspaceFolder = new ModelCatalogWorkspaceFolder(
    {
      resolveFileTarget: (selector) => this.resolveRuntimeFileTarget(selector),
      targetOf: (worktree) => this.runtimeFileTargets.forWorktree(worktree),
      resolveFolder: (selector) => this.resolveFolderWorkspaceSelector(selector),
      folderToWorktree: (folder) => this.folderWorkspaceToResolvedWorktree(folder),
      folderConnectionId: (folder) => this.resolveFolderWorkspaceConnectionId(folder),
      explicitWorktreeId: (selector) => this.getValidatedExplicitWorktreeIdSelector(selector),
      selectRepos: (selector) => this.selectReposBySelector(selector),
      buildWorktree: (worktreeId) => this.buildResolvedWorktreeFromId(worktreeId)
    },
    this.structuredSessionLocations
  )

  readonly workspaceChatRecords = new WorkspaceChatRecords(
    {
      getStore: () => this.store,
      hasSavedRecords: () => this.hasPersistedStructuredAgentSessionStore(),
      openRecords: () => this.openAgentSessionRecordStore(),
      findLocalWorktree: (worktreeId) =>
        this.buildResolvedWorktreeForHost(worktreeId, LOCAL_EXECUTION_HOST_ID) ??
        this.buildResolvedWorktreeFromId(worktreeId),
      targetOf: (worktree) => this.runtimeFileTargets.forWorktree(worktree),
      migrateTabSelections: (worktreeIds) => this.migrateClientSessionTabSelections(worktreeIds)
    },
    this.structuredSessionLocations
  )

  readonly structuredAccountHomes = new StructuredAgentAccountHomes({
    getAccounts: () => this.accounts,
    getCodexLaunchPreparer: () => this.prepareCodexStructuredLaunchFn,
    getCodexLaunchHomeReader: () => this.resolveCodexStructuredLaunchHomeFn,
    requireStore: () => this.requireStore(),
    launchEnv: (agent, settings) => this.structuredAgentLaunchEnv(agent, settings),
    resolveWorktreePath: async (selector) =>
      (await this.resolveRuntimeFileTarget(selector)).worktree.path
  })

  readonly selectedCodexHomeForChat = new SelectedCodexHomeForChat({
    getAccounts: () => this.accounts,
    getCodexLaunchPreparer: () => this.prepareCodexStructuredLaunchFn,
    getCodexLaunchHomeReader: () => this.resolveCodexStructuredLaunchHomeFn,
    requireStore: () => this.requireStore()
  })

  protected readonly chatWorkerEvents = new ChatWorkerRuntimeEvents({
    getTurnStopReportDeps: () => this.workerTurnStopReportDeps,
    getRuntimeId: () => this.getRuntimeId(),
    botRequestFailed: (failure) => this.botSessions.requestFailed(failure)
  })

  protected readonly cliWriterGuard = new StructuredSessionCliWriterGuard({
    getAgentProviderSessionRows: () => this.getAgentProviderSessionRows(),
    readHookCliWriterObservation: (row) => this.readHookCliWriterObservationFn?.(row) ?? null,
    createTerminalIdentityReadContext: () => this.createTerminalIdentityReadContext(),
    getPtyForPane: (paneKey, context) => this.getPtyRecordForPaneKey(paneKey, context),
    getExistingOrchestrationDb: () => this.getExistingOrchestrationDb(),
    issuePtyHandle: (pty, context) => this.issuePtyHandle(pty, context),
    getHandleForPane: (paneKey) => this.getTerminalHandleForPaneKey(paneKey),
    getProcessIncarnation: (handle, context) => this.getTerminalProcessIncarnation(handle, context)
  })

  private readonly savedLaunchResults = new SavedTerminalLaunchResults({
    getPty: (ptyId) => this.ptysById.get(ptyId),
    getPtyForPane: (paneKey) => this.getPtyRecordForPaneKey(paneKey)
  })

  private readonly conversationInOtherTerminal = new ConversationInOtherTerminal({
    getAgentRowsForProviderSession: (agent, session) =>
      this.getAgentRowsForProviderSession(agent, session),
    getPtyForPane: (paneKey) => this.getPtyRecordForPaneKey(paneKey),
    getSavedLayoutPtys: (paneKey) => mainSurfacesPtysForPane(this, paneKey),
    readProcessStartedAt: (ptyId, incarnationId) =>
      this.terminalRunFacts.readProcessStartedAt(ptyId, incarnationId),
    getLaunchResult: (ptyId) => this.getTerminalLaunchResult(ptyId),
    readPaneAgentIdentity: (paneKey) => this.readPaneAgentIdentity(paneKey),
    probePtyLiveness: (ptyId) => this.ptyController?.probePtyLiveness?.(ptyId),
    checkHookAgentPresence: (paneKey, exitedSince) =>
      this.checkHookAgentPresenceFn?.(paneKey, exitedSince)
  })

  abstract readonly structuredSessionMail: StructuredSessionMail

  /** A message a chat took; the connector seam keeps its turn's source for the chat's thread. */
  abstract onChatMessageAdmitted(message: AdmittedMessage): void

  protected hasPersistedStructuredAgentSessionStore(): boolean {
    return hasPersistedStructuredAgentSessionStoreOnDisk(getProfileUserDataPath())
  }

  prepareStructuredAgentSessionRevealWorkspace(location: AgentSessionExecutionLocation) {
    return prepareStructuredWorkspaceAuthority(this.requireStore(), location, (repo) =>
      this.listRepoWorktreesForResolution(repo)
    )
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
      runtime: this,
      location: this.structuredSessionLocations.ofRepo(repo, workspace),
      workspacePath: async () => workspace?.path ?? repo.path,
      accountHome: () => this.resolveStructuredAgentAccountHome(agent, 'read'),
      requireInstalledChatProgram: true
    })
    return support.supported
  }

  abstract openAgentSessionRecordStore(): Promise<AgentSessionRecordStore>

  migrateClientSessionTabSelections(worktreeIds: readonly (readonly [string, string])[]): void {
    this.clientSessionTabSelections.migrateWorktrees(worktreeIds)
  }

  resolveStructuredAgentAccountHome(
    ...args: Parameters<StructuredAgentAccountHomes['resolve']>
  ): ReturnType<StructuredAgentAccountHomes['resolve']> {
    return this.structuredAccountHomes.resolve(...args)
  }

  getStructuredAgentCliSourceRoute(source: {
    workspaceId: string
    paneKey: string
  }): StructuredAgentCliSourceRoute {
    const pty = this.getPtyRecordForPaneKey(source.paneKey)
    if (!pty) {
      return 'unknown'
    }
    const pane = this.resolveTerminalPane(source.paneKey, source.workspaceId)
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

  rememberSavedTerminalLaunchResult(ptyId: string, result: TerminalLaunchResult): void {
    this.savedLaunchResults.remember(ptyId, result)
  }

  getTerminalLaunchResult(ptyId: string): TerminalLaunchResult | undefined {
    return this.savedLaunchResults.get(ptyId)
  }

  clearSavedTerminalLaunchOnAgentHook(event: EnrichedAgentHookEventPayload): void {
    this.savedLaunchResults.clearOnAgentHook(event)
  }

  /** Whether another local pane's terminal may still run this conversation. */
  mayRunInAnotherTerminal(session: RefusedPaneResume, ownPaneKey: string): Promise<boolean> {
    return this.conversationInOtherTerminal.mayRun(session, ownPaneKey)
  }

  assertStructuredAdoptionTerminalWritersExited(
    ...args: Parameters<StructuredSessionCliWriterGuard['assertAdoptionWritersExited']>
  ): Promise<void> {
    return this.cliWriterGuard.assertAdoptionWritersExited(...args)
  }
}
