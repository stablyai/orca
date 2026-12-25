import type { RuntimeClientEvent } from '#shared/remote-runtime/session-graph/runtime-client-events'
import type {
  AgentStatusClearIpcPayload,
  AgentStatusIpcPayload
} from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { WorkspaceSessionPartitionId } from '#shared/workspace-session/teammate-homes-session-partition'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import { getRuntimeBrowserPageRegistry } from '../../browser/client-pages/runtime-browser-page-registry'
import { AgentGeneratedTabTitles } from '../layout/agent-generated-tab-titles'
import { launchStatement } from '../launch/launch-evidence'
import { OrcaRuntimeWithClaudeAgentTeamLeads } from '../launch/claude-agent-team-leads-runtime'
import type { TerminalIdentityReadContext } from '../query/terminal-identity-read-context'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import { markPaneSleeping } from '../surface/pane-start-statuses'
import { mainHoldsTerminal } from '../surface/main-pane-verdict'
import { withMainBoundLeaves } from '../surface/main-terminal-surfaces'
import { ExactTerminalStop } from './exact-terminal-stop'
import type { PaneLaunchConfigOf } from './hook-status-resume-records'
import { ProjectTerminalSpawnAdmission } from './project-terminal-spawn-admission'
import { ProjectTerminalStop } from './project-terminal-stop'
import { QuitResumeCapture } from './quit-resume-capture'
import { SharedWorktreeSleeps } from './shared-worktree-sleeps'
import { AgentResumeRecords } from './agent-resume-records'
import { WorktreeSleepResumeCapturer } from './worktree-sleep-resume-capture'
import { WorktreeTerminalClose } from './worktree-terminal-close'
import {
  WORKTREE_TERMINAL_SLEEP_TIMEOUT_MS,
  WorktreeTerminalSleep
} from './worktree-terminal-sleep'
import {
  commitRuntimeSessionEdit,
  WorktreeTerminalStops,
  type ReadyGraphWorkspaces
} from './worktree-terminal-stop'
import { WorktreeTerminalInventory } from './worktree-terminal-inventory'

/** Stops, closes and puts to sleep the terminals of a worktree or project, keeping what resumes their agents. */
export abstract class OrcaRuntimeWithWorktreeTerminalStops extends OrcaRuntimeWithClaudeAgentTeamLeads {
  protected abstract getPtyRecordForPaneKey(
    paneKey: string,
    context?: TerminalIdentityReadContext
  ): RuntimePtyWorktreeRecord | null
  abstract assertAgentSleepAdmitted(ptyId: string): void

  protected readonly agentTabTitles = new AgentGeneratedTabTitles({
    getStore: () => this.store,
    getTerminalWorktreeIdForPaneKey: (paneKey) => this.getTerminalWorktreeIdForPaneKey(paneKey),
    getWorkspaceSessionHostIdsForTab: (worktreeId, tabId) =>
      this.getWorkspaceSessionHostIdsForTab(worktreeId, tabId),
    orchestrationForPaneKey: (paneKey) => this.agentOrchestrationProjection.getForPaneKey(paneKey),
    apply: (command) => this.applyLayoutCommand(command)
  })

  /** Main's word on the Orca launch running in this pane now; the one check every saved note passes. */
  getLaunchStatementForPaneKey: PaneLaunchConfigOf = (paneKey, agent) =>
    launchStatement(this.getPtyRecordForPaneKey(paneKey), agent)

  private readonly agentResumeRecords = new AgentResumeRecords({
    getStore: () => this.store,
    getTerminalWorktreeIdForPaneKey: (paneKey) => this.getTerminalWorktreeIdForPaneKey(paneKey),
    getWorkspaceSessionHostIdForWorktree: (id) => this.getWorkspaceSessionHostIdForWorktree(id),
    getWorkspaceSessionHostIdsForTab: (worktreeId, tabId) =>
      this.getWorkspaceSessionHostIdsForTab(worktreeId, tabId),
    getLaunchStatementForPaneKey: (paneKey, agent) =>
      this.getLaunchStatementForPaneKey(paneKey, agent)
  })

  private readonly quitResumeCapture = new QuitResumeCapture(
    {
      readProviderSessionRows: () => this.getAgentProviderSessionSnapshotFn?.() ?? [],
      createTerminalIdentityReadContext: () => this.createTerminalIdentityReadContext(),
      hasLiveTerminalForPaneKey: (paneKey, context) =>
        this.hasLiveTerminalForPaneKey(paneKey, context),
      readPaneAgentIdentity: (paneKey, saved) => this.readPaneAgentIdentity(paneKey, saved),
      getTerminalWorktreeIdForPaneKey: (paneKey) => this.getTerminalWorktreeIdForPaneKey(paneKey),
      getPtyRecordForPaneKey: (paneKey, context) => this.getPtyRecordForPaneKey(paneKey, context)
    },
    this.agentResumeRecords
  )

  protected readonly sleepResumeRecords = new WorktreeSleepResumeCapturer(
    {
      collectPaneKeysForPty: (ptyId) => this.collectAgentStatusPaneKeysForPty(ptyId),
      getLaunchFacts: (ptyId) => this.ptysById.get(ptyId),
      getAgentPresenceCheck: () => this.checkHookAgentPresenceFn,
      readProviderSessionRows: (paneKey) =>
        this.getAgentProviderSessionRowsForPaneFn?.(paneKey) ?? [],
      readPaneAgentIdentity: (paneKey, saved) => this.readPaneAgentIdentity(paneKey, saved),
      getWorkspaceSessionHostIdForWorktree: (id) => this.getWorkspaceSessionHostIdForWorktree(id),
      commitSessionEdit: (hostId, edit) => this.commitWorkspaceSessionEdit(hostId, edit)
    },
    this.agentResumeRecords
  )

  private readonly terminalInventory = new WorktreeTerminalInventory({
    getPtys: () => this.ptysById,
    getLeaves: () => this.leaves,
    holdsTerminal: (ptyId) => mainHoldsTerminal(this, ptyId),
    getPtyLivenessVerdict: (ptyId) => this.getPtyLivenessVerdict(ptyId),
    getResolvedWorktreeMap: () => this.getResolvedWorktreeMap(),
    refreshPtyRecords: (...args) => this.refreshPtyWorktreeRecordsFromController(...args)
  })

  private readonly readyGraphWorkspaces: ReadyGraphWorkspaces = {
    captureReadyGraphEpoch: () => this.captureReadyGraphEpoch(),
    assertStableReadyGraph: (epoch) => this.assertStableReadyGraph(epoch),
    resolveWorkspaceSelector: (selector) => this.resolveWorkspaceSelector(selector)
  }

  private readonly exactTerminalStop = new ExactTerminalStop(
    {
      getPtys: () => this.ptysById,
      getPtyController: () => this.ptyController,
      assertAgentSleepAdmitted: (ptyId) => this.assertAgentSleepAdmitted(ptyId)
    },
    this.readyGraphWorkspaces,
    this.terminalInventory,
    this.intentionalPtyStops
  )

  private readonly worktreeTerminalSleep = new WorktreeTerminalSleep(
    {
      getPtys: () => this.ptysById,
      getPtyController: () => this.ptyController,
      getTerminalHandlesForPtyId: (ptyId) => this.getTerminalHandlesForPtyId(ptyId),
      noteWorkspaceSleepStops: (ptyIds) => this.sleptAgents.noteWorkspaceSleepStops(ptyIds),
      markPaneSleeping: (ptyId) => this.markPtyPaneSleeping(ptyId),
      emitClientEvent: (event) => this.emitClientEvent(event)
    },
    this.terminalLeases,
    this.terminalInventory,
    this.intentionalPtyStops,
    this.sleepResumeRecords
  )

  private readonly sharedWorktreeSleeps = new SharedWorktreeSleeps(
    {
      getRepos: () => this.store?.getRepos() ?? [],
      resolveWorkspaceSelector: (selector) => this.resolveWorkspaceSelector(selector)
    },
    this.worktreeTerminalSleep
  )

  private readonly worktreeTerminalStops = new WorktreeTerminalStops(
    {
      getStore: () => this.store,
      getPtys: () => this.ptysById,
      getPtyController: () => this.ptyController,
      boundLeaves: () => this.boundLeaves()
    },
    this.readyGraphWorkspaces
  )

  private readonly worktreeTerminalClose = new WorktreeTerminalClose(
    {
      getStore: () => this.store,
      getPtys: () => this.ptysById,
      boundLeaves: () => this.boundLeaves(),
      holdsTerminal: (ptyId) => mainHoldsTerminal(this, ptyId),
      getPtyLivenessVerdict: (ptyId) => this.getPtyLivenessVerdict(ptyId),
      getWorkspaceSessionHostIdForWorktree: (id) => this.getWorkspaceSessionHostIdForWorktree(id),
      listSessionTabs: (id) =>
        this.listMobileSessionTabs(`id:${id}`, undefined, { includeAgentSenders: false }),
      closeWorktreeTabsOwingPtyStops: (id, tabIds) =>
        this.explicitTabClose.closeWorktreeTabs(id, tabIds)
    },
    this.readyGraphWorkspaces,
    this.terminalLeases,
    this.worktreeTerminalStops
  )

  private readonly projectSpawnAdmission = new ProjectTerminalSpawnAdmission(
    () => this.store,
    this.terminalLeases
  )

  /** Closed by an update's last census until the stop; every spawn lease passes it. */
  readonly terminalUpdateAdmission = this.projectSpawnAdmission.updates

  private readonly projectTerminalStop = new ProjectTerminalStop(
    {
      getStore: () => this.store,
      getPtys: () => this.ptysById,
      getLeaves: () => this.leaves,
      stopTerminalsForWorktree: (selector, options) =>
        this.stopTerminalsForWorktree(selector, options),
      getBrowserPages: () => getRuntimeBrowserPageRegistry(this),
      listEdgeSessionWorktreeIds: () => [
        ...this.edgeCommands.emulatorWorktreeIds(),
        ...(this.agentBrowserBridge?.tabWorktreeIds?.() ?? []).map((id) => id ?? '')
      ],
      releaseRemovedWorktreeHostSessions: (id, entryPoint) =>
        this.releaseRemovedWorktreeHostSessions(id, entryPoint),
      chatTabs: this
    },
    this.projectSpawnAdmission,
    this.terminalLeases,
    this.terminalInventory
  )

  stopExactTerminalsForWorktree(...args: Parameters<ExactTerminalStop['stop']>) {
    return this.exactTerminalStop.stop(...args)
  }

  closeTerminalsForWorktree(...args: Parameters<WorktreeTerminalClose['close']>) {
    return this.worktreeTerminalClose.close(...args)
  }

  stopTerminalsForWorktree(...args: Parameters<WorktreeTerminalStops['stop']>) {
    return this.worktreeTerminalStops.stop(...args)
  }

  sleepTerminalsForWorktree(...args: Parameters<SharedWorktreeSleeps['sleep']>) {
    return this.sharedWorktreeSleeps.sleep(...args)
  }

  /** Puts one resumable agent's terminal to sleep beside other live ones; false until its stop is verified. */
  async sleepTerminalBesideOthers(
    worktreeSelector: string,
    ptyId: string,
    stillEligible: () => boolean
  ): Promise<boolean> {
    if (!this.sleepResumeRecords.mayResume(ptyId)) {
      return false
    }
    const { id } = await this.resolveWorkspaceSelector(worktreeSelector)
    const release = await this.terminalLeases.acquire(
      id,
      'exclusive',
      Date.now() + WORKTREE_TERMINAL_SLEEP_TIMEOUT_MS
    )
    try {
      this.assertAgentSleepAdmitted(ptyId)
      // Why before the stop: a PTY's exit clears its hook rows, and with them the session ids.
      const resumeCapture = await this.sleepResumeRecords.capture(id, new Set([ptyId]))
      if (!resumeCapture.get(ptyId)?.records.length) {
        return false
      }
      const stop = await this.exactTerminalStop.stop(worktreeSelector, [ptyId], {
        keepHistory: true,
        targetOnly: true,
        confirmStop: () => {
          if (!stillEligible()) {
            return false
          }
          this.sleptAgents.noteWorkspaceSleepStops([ptyId])
          return true
        }
      })
      if (stop.remainingLivePtyIds?.includes(ptyId)) {
        return false
      }
      this.markPtyPaneSleeping(ptyId)
      await this.sleepResumeRecords.persist(id, resumeCapture, [ptyId])
      return stop.postStopVerified
    } finally {
      release()
    }
  }

  stopTerminalsForProject(...args: Parameters<ProjectTerminalStop['stop']>) {
    return this.projectTerminalStop.stop(...args)
  }

  acquireWorktreeTerminalSpawn(...args: Parameters<ProjectTerminalSpawnAdmission['acquire']>) {
    return this.projectSpawnAdmission.acquire(...args)
  }

  getTerminalSleepClientEventSnapshot(): RuntimeClientEvent[] {
    return this.terminalLeases.sleepClientEvents()
  }

  protected getLivePtyIdsForWorktree(
    ...args: Parameters<WorktreeTerminalInventory['livePtyIds']>
  ): Set<string> {
    return this.terminalInventory.livePtyIds(...args)
  }

  protected commitWorkspaceSessionEdit(
    hostId: WorkspaceSessionPartitionId,
    edit: (session: WorkspaceSessionState) => WorkspaceSessionState | Error | null
  ): Promise<void> {
    return commitRuntimeSessionEdit(() => this.store, hostId, edit)
  }

  /** The launch statement for a pane whose PTY the caller already resolved. */
  getLaunchStatementForPty(ptyId: string, agent: string | null | undefined) {
    return launchStatement(this.ptysById.get(ptyId), agent)
  }

  readSavedResumeSource(...args: Parameters<AgentResumeRecords['readSaved']>) {
    return this.agentResumeRecords.readSaved(...args)
  }

  retireExitedPaneResume(...args: Parameters<AgentResumeRecords['retireExited']>) {
    return this.agentResumeRecords.retireExited(...args)
  }

  forgetRefusedSavedResume(...args: Parameters<AgentResumeRecords['forgetRefused']>) {
    return this.agentResumeRecords.forgetRefused(...args)
  }

  recordHookStatusResume(row: AgentStatusIpcPayload): void {
    this.agentResumeRecords.recordStatus(row)
  }

  forgetHookStatusResume(clear: AgentStatusClearIpcPayload): void {
    this.agentResumeRecords.forgetStatus(clear)
  }

  inResumeRecordOrder<T>(write: () => Promise<T>): Promise<T> {
    return this.agentResumeRecords.inOrder(write)
  }

  quitResumeRecordsFor(...args: Parameters<QuitResumeCapture['recordsFor']>) {
    return this.quitResumeCapture.recordsFor(...args)
  }

  private markPtyPaneSleeping(ptyId: string): void {
    const paneKey = this.paneOfPty(this.ptysById.get(ptyId)).paneKey
    if (paneKey) {
      // A slept pane still names its stopped terminal: views must wake it, never wait for it to bind.
      markPaneSleeping(this.paneStartStatuses, paneKey)
    }
  }

  /** Main's bound terminals too, registered or not. */
  private boundLeaves(): Iterable<{ worktreeId: string; ptyId: string | null }> {
    return withMainBoundLeaves(this, [...this.leavesByPtyId.values()].flat())
  }
}
