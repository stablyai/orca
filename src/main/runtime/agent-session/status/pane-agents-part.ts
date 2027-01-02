import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { AgentProviderSessionMetadata } from '#shared/agent-session/lifecycle/agent-session-resume'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentStatusOrchestrationContext } from '#shared/agent-status/contracts/agent-status-types'
import type { TerminalAgent } from '#shared/agent-status/identity/terminal-agent'
import type { AgentPaneActivityChange } from '#shared/agent-status/presentation/agent-list-status'
import { GENERIC_PROCESS_NAME_AGENTS } from '#shared/agent-status/process/agent-process-recognition'
import { hasCompatibleAgentTitleIdentity } from '#shared/agent-status/title/agent-title-owner'
import type { RuntimeTerminalAgentStatus } from '#shared/terminal/runtime/runtime-terminal-contracts'
import { AgentTransitionDetector } from '../../../agent-hooks/observations/agent-transition-detector'
import type { LazyRuntimeTerminalAgentPresence } from '../../construction/lazy-runtime-terminal-io'
import { structuredWorkerHandleAgentStatus } from '../../orchestration/addressing/groups/structured-worker-group-addressing'
import type { RuntimeAgentOrchestrationProjection } from '../../orchestration/crew/runtime-agent-orchestration-projection'
import { confirmRunTerminalShellAlone } from '../../terminal/lifecycle/run-terminal-client-use'
import type { RuntimePtyForegroundAgent } from '../../terminal/lifecycle/runtime-pty-foreground-agent'
import type { OpenCodeRunLifetimeStatus } from '../../terminal/output/opencode-run-lifetime-status'
import type { ReattachedAgentStatus } from '../../terminal/output/reattached-agent-status'
import type { TerminalScreenIdle } from '../../terminal/output/terminal-screen-idle'
import type { PtyHookRows } from '../../terminal/query/pty-hook-rows'
import type { RuntimeTerminalAgentPresenceOptions } from '../../terminal/query/runtime-terminal-agent-presence'
import type {
  RuntimeTerminalAgentStatusOptions,
  RuntimeTerminalAgentStatusQuery,
  RuntimeTerminalAgentStatusSnapshot
} from '../../terminal/query/runtime-terminal-agent-status-query'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import type { WindowlessTerminalActivity } from '../../terminal/stop/windowless-terminal-activity'
import type { AntigravityMailGuard } from '../../terminal/wait/antigravity-mail-guard'
import type { LaunchedAgentForeground } from '../../terminal/wait/launched-agent-foreground-verdict'
import type { LaunchedAgentForegrounds } from '../../terminal/wait/launched-agent-foregrounds'
import type { RestoredAgentDialogs } from '../../terminal/wait/restored-agent-dialogs'
import type { TuiIdleEvidenceSource } from '../../terminal/wait/tui-idle-evidence-source'
import type { FreshHookStatus, FreshHookStatuses } from './fresh-hook-statuses'
import { AskedPrompts } from './asked-prompts'
import { createPaneAgentDetection } from './pane-agent-detection'
import { PaneAgentIdentities } from './pane-agent-identities'
import { createPaneAgentProjections } from './pane-agent-projections'
import { createPaneAgentStatusReaders } from './pane-agent-status-readers'
import { createTerminalActivity } from './pane-agent-terminal-activity'
import type { PaneAgentStatuses } from './pane-agent-statuses'
import { recordManagementTitle } from './pane-agent-titles'
import { PaneScreenClaims } from './pane-screen-claims'
import type { PaneAgents, PaneAgentsDeps } from './pane-agents-contract'

export class PaneAgentsPart implements PaneAgents {
  readonly agentTransitions: AgentTransitionDetector
  readonly agentProjections: PaneAgents['agentProjections']
  readonly agentOrchestrationProjection: RuntimeAgentOrchestrationProjection
  readonly terminalActivity: WindowlessTerminalActivity

  readonly ptyForegroundAgent: RuntimePtyForegroundAgent
  readonly openCodeRunLifetime: OpenCodeRunLifetimeStatus
  readonly screenIdle: TerminalScreenIdle
  readonly reattachedAgentStatus: ReattachedAgentStatus
  readonly launchedAgentForegrounds: LaunchedAgentForegrounds

  readonly paneAgentStatuses: PaneAgentStatuses
  readonly ptyHookRows: PtyHookRows
  readonly antigravityMailGuard: AntigravityMailGuard
  readonly restoredAgentDialogs: RestoredAgentDialogs
  readonly terminalAgentStatus: RuntimeTerminalAgentStatusQuery
  readonly tuiIdleEvidenceSource: TuiIdleEvidenceSource
  readonly askedPrompts: AskedPrompts

  private readonly identities: PaneAgentIdentities
  private readonly screenClaims: PaneScreenClaims
  private readonly freshHookStatuses: FreshHookStatuses
  private readonly terminalAgentPresence: LazyRuntimeTerminalAgentPresence

  constructor(private readonly deps: PaneAgentsDeps) {
    this.identities = new PaneAgentIdentities(deps.records)
    this.screenClaims = new PaneScreenClaims(deps, this.identities)
    this.askedPrompts = new AskedPrompts(deps)

    const detection = createPaneAgentDetection(deps)
    this.ptyForegroundAgent = detection.ptyForegroundAgent
    this.openCodeRunLifetime = detection.openCodeRunLifetime
    this.screenIdle = detection.screenIdle
    this.reattachedAgentStatus = detection.reattachedAgentStatus
    this.launchedAgentForegrounds = detection.launchedAgentForegrounds

    const readers = createPaneAgentStatusReaders(
      deps,
      this.identities,
      detection,
      (handle, options) => this.isTerminalRunningAgent(handle, options)
    )
    this.paneAgentStatuses = readers.paneAgentStatuses
    this.ptyHookRows = readers.ptyHookRows
    this.antigravityMailGuard = readers.antigravityMailGuard
    this.restoredAgentDialogs = readers.restoredAgentDialogs
    this.freshHookStatuses = readers.freshHookStatuses
    this.terminalAgentPresence = readers.terminalAgentPresence
    this.terminalAgentStatus = readers.terminalAgentStatus
    this.tuiIdleEvidenceSource = readers.tuiIdleEvidenceSource

    this.agentProjections = createPaneAgentProjections(deps)
    this.agentOrchestrationProjection = this.agentProjections.orchestration
    this.terminalActivity = createTerminalActivity(deps)
    this.agentTransitions = new AgentTransitionDetector({
      resolveTabWorktreeId: (tabId) => deps.records.windowTabs.get(tabId)?.worktreeId,
      subscribeToPtyExit: (ptyId, listener) => deps.ptyHost.subscribeToPtyExit(ptyId, listener),
      now: Date.now
    })
  }

  getPaneTerminalAgent(ptyId: string | null | undefined): TerminalAgent | null {
    return this.identities.paneAgent(ptyId)
  }

  getPaneAgentForTuiIdle(ptyId: string | null | undefined): TuiAgent | null {
    return this.identities.paneTuiAgent(ptyId)
  }

  getPtyAgent(ptyId: string): TerminalAgent | null {
    return this.identities.inputAgent(ptyId)
  }

  readPaneAgentIdentity(
    ...args: Parameters<PaneAgentStatuses['readIdentity']>
  ): ReturnType<PaneAgentStatuses['readIdentity']> {
    return this.paneAgentStatuses.readIdentity(...args)
  }

  readAgentStatusOfPanes(paneKeys: readonly string[]): AgentStatusIpcPayload[] {
    const { inputs } = this.deps.host
    return this.paneAgentStatuses.list(
      paneKeys.flatMap((paneKey) => inputs.getAgentStatusSnapshotForPane?.(paneKey) ?? [])
    )
  }

  getAgentRowsForProviderSession(
    agent: string,
    session: AgentProviderSessionMetadata
  ): AgentStatusIpcPayload[] {
    return this.deps.host.inputs.getAgentProviderSessionRowsForSession?.(agent, session) ?? []
  }

  getAgentProviderSessionRows(tabId?: string): AgentStatusIpcPayload[] {
    return this.deps.host.inputs.getAgentProviderSessionSnapshot?.(tabId) ?? []
  }

  getAgentStatusRowsForPane(paneKey: string): AgentStatusIpcPayload[] {
    return this.deps.host.inputs.getAgentProviderSessionRowsForPane?.(paneKey) ?? []
  }

  readPtyAgentStatusRow(
    ptyId: string,
    pty: RuntimePtyWorktreeRecord
  ): AgentStatusIpcPayload | undefined {
    const { records, host } = this.deps
    const [shownIn] = records.getLeavesForPty(ptyId).map((leaf) => records.makeRuntimePaneKey(leaf))
    const paneKey = shownIn ?? records.paneOfPty(pty).paneKey
    return paneKey ? host.inputs.getAgentStatusSnapshotForPane?.(paneKey)[0] : undefined
  }

  /** The agent in front of `handle` right now; null when unreadable, or when only a shared name was seen. */
  async identifyLiveTerminalAgent(handle: string): Promise<TerminalAgent | null> {
    let ptyId: string | null = null
    try {
      ptyId = this.deps.records.getTerminalPtyIdForHandle(handle)
    } catch {
      return null
    }
    if (!ptyId) {
      return null
    }
    const agent = await this.ptyForegroundAgent.identifyForeground(ptyId)
    return agent && !GENERIC_PROCESS_NAME_AGENTS.has(agent) ? agent : null
  }

  launchedAgentTerminalIdentity(ptyId: string): unknown {
    return this.deps.records.ptysById.get(ptyId)
  }

  readLaunchedAgentForeground(
    ...args: Parameters<LaunchedAgentForegrounds['readLaunchedAgentForeground']>
  ): Promise<LaunchedAgentForeground> {
    return this.launchedAgentForegrounds.readLaunchedAgentForeground(...args)
  }

  readCommandMarkForeground(ptyId: string, agent: TuiAgent): Promise<LaunchedAgentForeground> {
    return this.launchedAgentForegrounds.readCommandMarkForeground(ptyId, agent)
  }

  launchedAgentHostProvesAgent(ptyId: string): boolean {
    return this.launchedAgentForegrounds.hostProvesAgent(ptyId)
  }

  launchedAgentHostProvesShellAlone(ptyId: string): boolean {
    return this.launchedAgentForegrounds.hostProvesShellAlone(ptyId)
  }

  confirmTerminalShellAlone(ptyId: string): Promise<boolean> {
    return confirmRunTerminalShellAlone(this.deps.ptyHost.ptyController, ptyId)
  }

  claimIdleShellPromptForPty(ptyId: string): Promise<boolean> {
    return this.screenClaims.shellPrompt(ptyId)
  }

  shellTakesPaste(ptyId: string): Promise<boolean> {
    return this.screenClaims.shellPaste(ptyId)
  }

  claimStartupDialogChoice(ptyId: string, prompt: string): boolean {
    return this.screenClaims.startupDialogChoice(ptyId, prompt)
  }

  /** The hook store's verdict on the agent in this terminal, keeping exits proven since `exitedSince`. */
  checkTerminalAgentPresence(
    handle: string,
    exitedSince: number
  ): Promise<'live' | 'unverifiable' | 'exited' | null> {
    const ptyId = this.ptyIdOfHandle(handle)
    return ptyId
      ? this.deps.workers().recheckHookAgentPresenceForPty(ptyId, exitedSince)
      : Promise.resolve(null)
  }

  /** A worker now owns this terminal; drop any agent exit the hook store proved before it. */
  forgetTerminalAgentExit(handle: string): void {
    const ptyId = this.ptyIdOfHandle(handle)
    if (ptyId) {
      this.deps.host.inputs.forgetHookAgentExit?.(
        this.deps.records.collectAgentStatusPaneKeysForPty(ptyId)
      )
    }
  }

  private ptyIdOfHandle(handle: string): string | null | undefined {
    const { records } = this.deps
    return (records.getLivePtyForHandle(handle)?.record ?? records.handles.get(handle))?.ptyId
  }

  async getTerminalAgentStatus(
    handle: string,
    options?: RuntimeTerminalAgentStatusOptions
  ): Promise<RuntimeTerminalAgentStatus> {
    // A restored permission wait reads its screen first, so a dialog answered after the restart lifts it (#35962).
    await this.restoredAgentDialogs.refreshWait(handle, this.getTerminalAgentStatusPtyId(handle))
    const status = await this.terminalAgentStatus.getStatus(handle, options)
    return this.deps.restarts().withChatAgentFacts(handle, status)
  }

  getTerminalAgentStatusPtyId(handle: string): string {
    return this.terminalAgentStatus.getPtyId(handle)
  }

  getTerminalAgentStatusSnapshot(
    handle: string,
    expectedPtyId: string,
    waitTextOverride?: string
  ): RuntimeTerminalAgentStatusSnapshot {
    const snapshot = this.terminalAgentStatus.getSnapshot(handle, expectedPtyId)
    return waitTextOverride === undefined ? snapshot : { ...snapshot, waitText: waitTextOverride }
  }

  /** Null for a stale handle: a group send probes every member and must not fail on one. */
  async getAgentStatusForHandle(handle: string): Promise<string | null> {
    // A structured worker has no pane or title, and its journal answers even after its chat was closed.
    const structured = await structuredWorkerHandleAgentStatus(
      handle,
      this.deps.orchestration.openedDb
    )
    if (structured !== undefined) {
      return structured
    }
    try {
      const ptyId = this.getTerminalAgentStatusPtyId(handle)
      return this.getTerminalAgentStatusSnapshot(handle, ptyId).titleStatus
    } catch {
      return null
    }
  }

  async isTerminalRunningAgent(
    handle: string,
    options?: RuntimeTerminalAgentPresenceOptions
  ): Promise<boolean> {
    // A slept agent is an idle one to every caller: input wakes it in place.
    return (
      this.deps.resume().sleptAgents.paneForHandle(handle) !== null ||
      this.terminalAgentPresence.isRunning(handle, options)
    )
  }

  getFreshExplicitAgentStatusForHandle(handle: string, ptyId: string): FreshHookStatus {
    return this.freshHookStatuses.ofHandle(handle, ptyId)
  }

  getFreshExplicitAgentStatusForPty(
    ...args: Parameters<FreshHookStatuses['ofCurrentProcess']>
  ): FreshHookStatus {
    return this.freshHookStatuses.ofCurrentProcess(...args)
  }

  hookReportsTurns(ptyId: string): boolean {
    return this.freshHookStatuses.reportsTurns(ptyId)
  }

  getRunningAgentTurnStart(ptyId: string): number | null {
    return this.freshHookStatuses.runningTurnStart(ptyId)
  }

  shouldDelayPtyBackedMobileSnapshotForForegroundAgent(
    pty: RuntimePtyWorktreeRecord,
    title: string
  ): boolean {
    return (
      !pty.launchAgent && pty.foregroundAgent === null && hasCompatibleAgentTitleIdentity(title)
    )
  }

  setPtyManagementTitleFromObservedTitle(
    pty: RuntimePtyWorktreeRecord,
    title: string | null | undefined,
    observedAt: number
  ): void {
    recordManagementTitle(pty, title, observedAt)
  }

  restoreReattachedAgentStatus(ptyId: string): void {
    this.reattachedAgentStatus.restore(ptyId)
  }

  /** The window decides, and its answer is kept so the next worktree.ps already shows it. */
  async applyAgentPaneActivity(change: AgentPaneActivityChange): Promise<void> {
    const { window, events } = this.deps
    if (!window.notifier) {
      throw new Error('agent_activity_needs_desktop_window')
    }
    events.agentList.set(await window.notifier.applyAgentPaneActivity(change))
  }

  getAgentStatusOrchestrationContextForPaneKey(
    paneKey: string
  ): AgentStatusOrchestrationContext | undefined {
    const handle = this.deps.records.getTerminalHandleForPaneKey(paneKey)
    return handle
      ? this.agentOrchestrationProjection.getForHandle(handle, undefined, { paneKey })
      : undefined
  }

  readonly getAgentStatusTerminalHandleForPaneKey = (paneKey: string): string | undefined =>
    this.deps.records.getTerminalHandleForPaneKey(paneKey) ?? undefined

  onAgentStatusRowChanged(paneKey: string): void {
    this.agentProjections.orchestrationReply.invalidate()
    const { holds } = this.deps.mail().orchestrationMailboxPointerDelivery
    const ptyId = holds.hasAny() && this.deps.records.getPtyRecordForPaneKey(paneKey)?.ptyId
    if (ptyId) {
      holds.agentTurnChanged(ptyId)
    }
  }
}
