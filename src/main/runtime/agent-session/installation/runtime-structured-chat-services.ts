import type { AdmittedMessage } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host-types'
import type { StructuredAgentCliSourceRoute } from '../../../native-chat/conversation-adoption/structured-agent-cli-source'
import type { EnrichedAgentHookEventPayload } from '../../../agent-hooks/server/server-types'
import type { TerminalLaunchResult } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { RefusedPaneResume } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { OrcaRuntimeWithGetPtyRecordForPaneKey } from '../../orchestration/mailbox/routing/terminal-pane-mail-routing'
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

  abstract onStructuredSessionStatusForMail(
    ...args: Parameters<OrcaRuntimeWithGetPtyRecordForPaneKey['onStructuredSessionStatusForMail']>
  ): ReturnType<OrcaRuntimeWithGetPtyRecordForPaneKey['onStructuredSessionStatusForMail']>

  abstract onStructuredSessionTabHidden(
    ...args: Parameters<OrcaRuntimeWithGetPtyRecordForPaneKey['onStructuredSessionTabHidden']>
  ): ReturnType<OrcaRuntimeWithGetPtyRecordForPaneKey['onStructuredSessionTabHidden']>

  abstract structuredChatMailOwed(
    ...args: Parameters<OrcaRuntimeWithGetPtyRecordForPaneKey['structuredChatMailOwed']>
  ): ReturnType<OrcaRuntimeWithGetPtyRecordForPaneKey['structuredChatMailOwed']>

  /** A message a chat took; the connector seam keeps its turn's source for the chat's thread. */
  abstract onChatMessageAdmitted(message: AdmittedMessage): void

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
