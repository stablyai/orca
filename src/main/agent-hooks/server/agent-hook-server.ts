import type { AgentHookEventPayload } from '#shared/agent-hook-listener/listener-event'
import type { HookListenerState } from '#shared/agent-hook-listener/listener-state'
import { normalizeHookPayload } from '#shared/agent-hook-listener/normalization/normalize-hook-payload'
import type { HookRootEvidenceReader } from '#shared/agent-hook-listener/presence/hook-process-root-evidence'
import type { ClaudeTerminalEvidence } from '#shared/agent-hook-listener/providers/claude/lifecycle/claude-terminal-interrupt'
import { parseFormEncodedBody } from '#shared/agent-hook-listener/request-body'
import type { AgentHookSource } from '#shared/agent-hook-listener/transport/agent-hook-relay'
import type {
  AgentStatusIpcPayload,
  RefusedPaneResume
} from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentInterruptInferenceRequest } from '#shared/agent-status/lifecycle/agent-interrupt-intent'
import type { AgentQuestionAnsweredInferenceRequest } from '#shared/agent-status/lifecycle/agent-question-answered-intent'
import type { ExecutionHostScope } from '#shared/execution-host/execution-host'
import type { StructuredAgentSessionStatusPublisher } from '../../native-chat/agent-session-wire/observations/structured-agent-session-status-ownership'
import { createAgentHookServerParts } from './agent-hook-server-parts'
import type { ClaudePermissionHolds } from './claude/claude-permission-hook-hold'
import type { LaunchResumeIdentityEvent } from './ingest/launch-resume-identity-event'
import type { RemoteAgentStatusEnvelope } from './ingest/remote-envelope-normalization'
import type { TerminalStatusEvent } from './ingest/terminal-status-event'
import type { PaneKeyAliasPersistenceListener } from './panes/pane-key-aliases'
import type { TerminalPaneLifecycle } from './panes/terminal-pane-host'
import type { HookRowWorkspace } from './rows/hook-row-workspace-filing'
import type { EnrichedAgentHookEventPayload } from './rows/status-row-types'
import type {
  AgentHookStatusFreshnessObservation,
  StatusDropListener,
  StatusRowMutationListener
} from './rows/status-subscribers'
import type { HookServerStartOptions } from './transport/hook-server-start-options'

type Parts = ReturnType<typeof createAgentHookServerParts>
type Args<
  Part extends keyof Parts,
  Method extends keyof Parts[Part]
> = Parts[Part][Method] extends (...args: infer A) => unknown ? A : never

/** Main's record of what every agent is doing: who reports it, who reads it, and the HTTP server
 *  local hooks post to. The work is its parts'; this is the surface other areas call. */
export class AgentHookServer {
  private readonly parts = createAgentHookServerParts()
  readonly claudeAgentViews = this.parts.claudeViews.bridge
  readonly structuredChildWork = this.parts.structuredChildWork

  // Server and settings.

  start(options?: HookServerStartOptions): Promise<void> {
    return this.parts.lifecycle.start(options)
  }

  openHeldIngress(): Promise<void> {
    return this.parts.lifecycle.openHeldIngress()
  }

  stop(options?: { keepStatus?: boolean }): void {
    this.parts.stop(options)
  }

  setStatusHooksEnabled(...args: Args<'statusHooks', 'set'>): void {
    this.parts.statusHooks.set(...args)
  }

  whenRestoredOwnersChecked = () => this.parts.owner.whenRestoredOwnersChecked()

  buildPtyEnv(awaitingHookDecision = false): Record<string, string> {
    return this.parts.runtimeEnv.buildPtyEnv(awaitingHookDecision)
  }

  get endpointFilePath(): string | null {
    return this.parts.runtimeEnv.endpointFilePath
  }

  get lastStatusPath(): string | null {
    return this.parts.persistence.filePath
  }

  flushStatusPersistSync = () => this.parts.persistence.flushSync()

  setTerminalPaneLifecycle(lifecycle: TerminalPaneLifecycle): void {
    this.parts.terminals.attach(lifecycle)
  }

  setTmuxManagedPtyResolver(...args: Args<'tmuxStatus', 'setManagedPtyResolver'>): void {
    this.parts.tmuxStatus.setManagedPtyResolver(...args)
  }

  setHookRootEvidenceReader(reader: HookRootEvidenceReader): void {
    this.parts.ownerChecks.setRootEvidenceReader(reader)
  }

  setCliWriterExecutionMatcher(...args: Args<'cliWriters', 'setMatcher'>): void {
    this.parts.cliWriters.setMatcher(...args)
  }

  setHookRowWorkspace(resolve: HookRowWorkspace | null): void {
    this.parts.rowFiling.setResolver(resolve)
  }

  setClaudePermissionHolds(holds: ClaudePermissionHolds | null): void {
    this.parts.claudePermissionHooks.set(holds)
  }

  setOpenDialogReader(...args: Args<'openDialogs', 'setDialogReader'>): void {
    this.parts.openDialogs.setDialogReader(...args)
  }

  // Listeners.

  setListener(listener: ((payload: EnrichedAgentHookEventPayload) => void) | null): void {
    this.parts.subscribers.setAgentStatusListener(listener)
    if (listener) {
      this.parts.reads.replayTo(listener)
    }
  }

  setPaneStatusClearListener(...args: Args<'subscribers', 'setPaneStatusClearListener'>): void {
    this.parts.subscribers.setPaneStatusClearListener(...args)
  }

  setClaudeStatusLineListener(...args: Args<'subscribers', 'setClaudeStatusLineListener'>): void {
    this.parts.subscribers.setClaudeStatusLineListener(...args)
  }

  setTransportInterferenceListener(
    ...args: Args<'subscribers', 'setTransportInterferenceListener'>
  ): void {
    this.parts.subscribers.setTransportInterferenceListener(...args)
  }

  setLateHookListener(...args: Args<'subscribers', 'setLateHookListener'>): void {
    this.parts.subscribers.setLateHookListener(...args)
  }

  setStartupPromptClaimListener(
    ...args: Args<'subscribers', 'setStartupPromptClaimListener'>
  ): void {
    this.parts.subscribers.setStartupPromptClaimListener(...args)
  }

  setPaneKeyAliasPersistenceListener(listener: PaneKeyAliasPersistenceListener | null): void {
    this.parts.aliases.setPersistenceListener(listener)
  }

  subscribeEnrichedStatus = (listener: (payload: EnrichedAgentHookEventPayload) => void) =>
    this.parts.subscribers.subscribeEnriched(listener)

  /** Accepted duplicate evidence renews leases without becoming a semantic row mutation. */
  subscribeStatusFreshness = (listener: (status: AgentHookStatusFreshnessObservation) => void) =>
    this.parts.subscribers.freshness.subscribe(listener)

  subscribeStatusRowMutations = (listener: StatusRowMutationListener) =>
    this.parts.subscribers.rowMutations.subscribe(listener)

  subscribeStatusRowEnds = (listener: (row: EnrichedAgentHookEventPayload) => void) =>
    this.parts.subscribers.rowEnds.subscribe(listener)

  /** Include user-dismissed rows, which bypass pane-clear events but must still retire pane-owned UI. */
  subscribeStatusDrop = (listener: StatusDropListener) =>
    this.parts.subscribers.drops.subscribe(listener)

  /** Survives window teardown and works under headless serve, unlike the window's single listener slot. */
  subscribePaneStatusClear = (...args: Args<'subscribers', 'subscribePaneClears'>) =>
    this.parts.subscribers.subscribePaneClears(...args)

  subscribeRemoteInterruptRequests = (
    ...args: Args<'interrupts', 'subscribeRemoteInterruptRequests'>
  ) => this.parts.interrupts.subscribeRemoteInterruptRequests(...args)

  // What each pane shows.

  getStatusSnapshot = (options?: { excludeEndedProviderSessions?: boolean }) =>
    this.parts.reads.snapshot(options)
  getStatusSnapshotForPane = (paneKey: string) => this.parts.reads.forPane(paneKey)
  getStatusRowsForPaneOrHandle = (paneKey: string, terminalHandle?: string | null) =>
    this.parts.reads.forPaneOrHandle(paneKey, terminalHandle)
  getPublicStatusSnapshotForPane = (paneKey: string, terminalHandle?: string | null) =>
    this.parts.reads.publicRowsForPane(paneKey, terminalHandle)
  getAcceptedReply = (paneKey: string, leadTurnKey: number) =>
    this.parts.reads.acceptedReply(paneKey, leadTurnKey)
  getProviderSessionSourceRowsForTab = (tabId: string) =>
    this.parts.providerSessionRows.forTab(tabId)
  getProviderSessionSourceRowsForSessionId = (sessionId: string) =>
    this.parts.providerSessionRows.forSessionId(sessionId)
  getProviderSessionSourceRowsForSession = (...args: Args<'providerSessionRows', 'forSession'>) =>
    this.parts.providerSessionRows.forSession(...args)

  // Which agent each pane runs, and whether it still does.

  paneAgentIdentity = (...args: Args<'agents', 'identityOf'>) =>
    this.parts.agents.identityOf(...args)
  hasVerifiableAgentProcess = (paneKey: string) => this.parts.agents.hasVerifiableProcess(paneKey)
  terminalAgentPlaces = (...args: Args<'agentDirectory', 'placesOf'>) =>
    this.parts.agentDirectory.placesOf(...args)
  isTerminalAgentId = (id: string) => this.parts.agentDirectory.isTerminalId(id)
  terminalAgentIdsOfProviderSession = (providerSessionId: string) =>
    this.parts.agentDirectory.idsOfProviderSession(providerSessionId)
  terminalAgentTranscriptSource = (...args: Args<'agentDirectory', 'transcriptSource'>) =>
    this.parts.agentDirectory.transcriptSource(...args)
  terminalAgentProviderSessionId = (...args: Args<'agentDirectory', 'savedProviderSessionId'>) =>
    this.parts.agentDirectory.savedProviderSessionId(...args)
  resolvePaneAgentId = (...args: Args<'agentDirectory', 'idOfPane'>) =>
    this.parts.agentDirectory.idOfPane(...args)
  claudeSubagentInView = (paneKeys: Iterable<string>) =>
    this.parts.claudeViews.subagentInView(paneKeys)
  checkAgentPresence = (paneKey: string) => this.parts.presence.check(paneKey)
  checkAgentPresenceSince = (paneKey: string, exitedSince: number) =>
    this.parts.presence.checkSince(paneKey, exitedSince)
  isAgentExitProven = (paneKey: string) => this.parts.exits.of(paneKey)?.proven === true
  agentAcceptsInput = (paneKey: string) => this.parts.presence.acceptsInput(paneKey)
  paneConversationCameFrom = (...args: Args<'continuations', 'paneConversationCameFrom'>) =>
    this.parts.continuations.paneConversationCameFrom(...args)
  readCliWriterObservation = (expected: AgentStatusIpcPayload) =>
    this.parts.presence.readCliWriterObservation(expected)

  // Status restored from the last run.

  readRestoredAgentStatus = (paneKey: string) => this.parts.restored.agentStatus(paneKey)
  subscribeStatusHydration = (listener: () => void) => this.parts.owner.hydrated.subscribe(listener)
  listUnconfirmedRestoredStatuses = () => this.parts.restored.listUnconfirmed()

  /** Spend before starting anything. A second startup must never prompt the same cut turn again. */
  takeRebootedTurns = (bootId: string) => this.parts.restored.takeRebootedTurns(bootId)

  /** Reconcile saved rows once the workspace can answer which panes still exist. */
  pruneUnplacedPanes(): void {
    this.parts.restored.pruneUnplaced()
  }

  // Status arriving from elsewhere than local hooks.

  ingestTerminalStatus(event: TerminalStatusEvent): void {
    this.parts.terminalStatus.ingest(event)
  }

  ingestProgramStatusFacet(...args: Args<'programStatus', 'ingestFacet'>): void {
    this.parts.programStatus.ingestFacet(...args)
  }

  recordLaunchResumeIdentity(event: LaunchResumeIdentityEvent): void {
    this.parts.launchIdentity.record(event)
  }

  ingestStructuredStatus(...args: Args<'structuredStatus', 'ingest'>): void {
    this.parts.structuredStatus.ingest(...args)
  }

  dropStructuredStatus(...args: Args<'structuredStatus', 'drop'>): void {
    this.parts.structuredStatus.drop(...args)
  }

  withSavedStructuredStatusGroup(
    visit: (sink: StructuredAgentSessionStatusPublisher) => void
  ): void {
    const { structuredStatus } = this.parts
    visit({
      publish: (summary, subject) => structuredStatus.ingest(summary, subject),
      forget: (subject) => structuredStatus.drop(subject)
    })
  }

  /** Call as each relay link starts, before its first envelope. */
  beginRemoteRelaySession(connectionId: string): void {
    this.parts.relaySessions.begin(connectionId)
  }

  /** Relay payloads cross the SSH trust boundary and require canonical validation here. */
  ingestRemote(envelope: RemoteAgentStatusEnvelope, connectionId: string | null): void {
    this.parts.relayedHooks.ingest(envelope, connectionId)
  }

  /** Issue pane-root bindings for a relay's request on the link generation current when it
   *  asked; a link restart during the read issues nothing. */
  relayPaneRootIssuer(
    connectionId: string
  ): (paneKey: string, incarnation: string, isCurrent: () => boolean) => string | undefined {
    const { relaySessions } = this.parts
    const generation = relaySessions.generation(connectionId)
    return (paneKey, incarnation, isCurrent) =>
      relaySessions.issuePaneRoot(connectionId, generation, paneKey, incarnation, isCurrent)
  }

  inferInterrupt = (request: AgentInterruptInferenceRequest) => this.parts.interrupts.infer(request)
  inferQuestionAnswered = (request: AgentQuestionAnsweredInferenceRequest) =>
    this.parts.questionAnswers.infer(request)

  observeClaudeTerminalEvidence(paneKey: string, evidence: ClaudeTerminalEvidence): void {
    if (evidence.kind === 'input') {
      if (evidence.fromUser && evidence.data.length > 0) {
        this.parts.endings.clearSystemSessionQueryEnding()
      }
      this.parts.facets.noteInput(paneKey)
    }
    this.parts.interrupts.observeClaudeTerminal(paneKey, evidence)
  }

  // Pane authority.

  resolvePaneAuthorityOwner = (paneKey: string) => this.parts.aliases.resolve(paneKey)
  getHydratedLaunchTokenHashForPaneKey = (paneKey: string) =>
    this.parts.launchAuthority.tokenHashes.get(this.parts.aliases.resolve(paneKey))
  attestCompatibilityAuthority = (...args: Args<'launchAuthority', 'attest'>) =>
    this.parts.launchAuthority.attest(...args)
  canTransferPaneAuthority = (...args: Args<'aliases', 'canTransferFrom'>) =>
    this.parts.aliases.canTransferFrom(...args)

  registerPaneKeyAlias(...args: Args<'aliases', 'register'>): void {
    this.parts.aliases.register(...args)
  }

  transferPaneAuthority(...args: Args<'paneMove', 'transfer'>): void {
    this.parts.paneMove.transfer(...args)
  }

  refilePane(...args: Args<'paneMove', 'refile'>): void {
    this.parts.paneMove.refile(...args)
  }

  /** Undoes the move `ptyId` made out of `physicalPaneKey`: its status and later posts land there again. */
  returnPaneAuthority(physicalPaneKey: string, ptyId: string): void {
    this.parts.paneMove.return(physicalPaneKey, ptyId)
  }

  retirePaneAuthority(paneKey: string, retirementId?: string): void {
    this.parts.teardown.retire(paneKey, retirementId)
  }

  restorePaneAuthority(paneKey: string): boolean {
    return this.parts.paneFences.restorePane(paneKey)
  }

  clearPaneKeyAliasesForPty(...args: Args<'teardown', 'clearForPty'>): void {
    this.parts.teardown.clearForPty(...args)
  }

  // Agents and panes that end.

  /** Dismiss the row while preserving the live agent's caches; PTY teardown uses clearPaneState. */
  dropStatusEntry(...args: Args<'removal', 'drop'>): void {
    this.parts.removal.drop(...args)
  }

  clearPaneState(...args: Args<'teardown', 'clear'>): void {
    this.parts.teardown.clear(...args)
  }

  /** Drop every status/cache claim attributable to a closed tab prefix. */
  dropStatusEntriesByTabPrefix(tabId: string): void {
    this.parts.tabTeardown.drop(tabId)
  }

  dropStatusEntriesForRemovedWorktree(worktreeId: string, host?: ExecutionHostScope): void {
    this.parts.worktreeTeardown.drop(worktreeId, host)
  }

  /** The host refused `paneKey`'s saved resume because a native chat is its conversation's home:
   *  forget the pane's claim here, with no resumable remnant, and tell renderers to forget theirs. */
  forgetRefusedPaneResume(paneKey: string, refused: RefusedPaneResume): void {
    this.parts.removal.forgetRefusedPaneResume(paneKey, refused)
  }

  retireProcessAuthority(...args: Args<'commandMarks', 'retireProcessAuthority'>): void {
    this.parts.commandMarks.retireProcessAuthority(...args)
  }

  /** Shells without command marks need the owning host's process-tree proof. */
  reconcilePaneProcessExit(paneKey: string): Promise<void> {
    return this.parts.commandMarks.reconcileQuietShell(paneKey)
  }

  reconcileEndedProcessForPaneKeys(...args: Args<'reconciliation', 'reconcile'>): number {
    return this.parts.reconciliation.reconcile(...args)
  }

  settleExitProofForSleep(paneKey: string): Promise<null> {
    return this.parts.commandMarks.settleForSleep(paneKey)
  }

  noteSystemSessionQueryEnding(now?: number): void {
    this.parts.endings.noteSystemSessionQueryEnding(now)
  }

  noteUserEndedAgent(...args: Args<'endings', 'noteUserEnded'>): void {
    this.parts.endings.noteUserEnded(...args)
  }

  retireUserClosedPaneResume(paneKey: string): void {
    this.parts.endings.retireClosedPaneResume(paneKey)
  }

  /** A successor or worker attach invalidates the old agent's exit. */
  forgetAgentExit(paneKey: string): void {
    this.parts.exits.forget(paneKey)
  }

  retireSleepingPaneOnSpawn(...args: Args<'paneSleep', 'endOnSpawn'>): void {
    this.parts.paneSleep.endOnSpawn(...args)
  }

  /** The physical stop changes presence, never the accepted completion or its clocks. */
  settleTerminalPaneSleep(...args: Args<'paneSleep', 'settle'>): boolean {
    return this.parts.paneSleep.settle(...args)
  }

  _getStateForTests(): HookListenerState {
    return this.parts.rows.state
  }

  _resetCachesForTests(): void {
    this.parts.resetCachesForTests()
  }
}

export const agentHookServer = new AgentHookServer()

export const _internals = {
  // Bind normalization to singleton state so tests exercise its caches.
  normalizeHookPayload: (
    source: AgentHookSource,
    body: unknown,
    expectedEnv: string
  ): AgentHookEventPayload | null =>
    normalizeHookPayload(agentHookServer._getStateForTests(), source, body, expectedEnv),
  parseFormEncodedBody,
  resetCachesForTests: (): void => agentHookServer._resetCachesForTests()
}
