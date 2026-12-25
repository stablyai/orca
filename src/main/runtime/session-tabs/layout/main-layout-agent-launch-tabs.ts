import { noteRequestWrite } from '../../../persistence/request-write-scope'
// Main-owned early launch tabs are written before launch and withdrawn through main close; paired-runtime workspaces retain window relay.
import { OrcaRuntimeWithCloseStructuredAgentSessionTab } from '../chat/structured-session-tab-close'
import type {
  AgentLaunchTabPublished,
  AgentLaunchTabPublishRequest
} from '../../../../shared/agent-launch/contracts/agent-launch-tab-publication'
import type { AgentLaunchPlacementReceipt } from '../../../../shared/agent-launch/contracts/agent-launch-intent'
import {
  AGENT_LAUNCH_PANE_REFUSED_CODE,
  type AgentLaunchPaneAddress,
  type AgentLaunchPaneVerdict
} from '../../../../shared/agent-launch/contracts/agent-launch-pane-verdict'
import {
  forgetFailedAgentLaunches,
  resolveAgentLaunchPaneVerdict
} from '../../../agent-launch/agent-launch-pane-attachment'
import { makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import type {
  RestoredPane,
  RestoredPaneStartPlan,
  RestoredPaneTrigger,
  StartedPty
} from '../../terminal/recovery/restored-pane-start'
import { parseExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { RuntimePtyWorktreeRecord } from '../../terminal/records/runtime-terminal-state-records'
import type { TerminalIdentityReadContext } from '../../terminal/query/terminal-identity-read-context'
import type { FocusEditorTabOptions } from '../../client/events/runtime-notifier-contract'
import { structuredAgentSessionHostTabId } from '../../../../shared/agent-session/view/structured-agent-session-host-tab-id'
import { LocalChatTabs } from '../chat/local-chat-tabs'
import { windowOwns } from '../person/person-workspace-target'

/** Where the tab landed against where the launch asked for it, as the window reports it. */
function placementFallback(
  asked: AgentLaunchTabPublishRequest['placement'],
  landed: string,
  anchored: boolean
): AgentLaunchPlacementReceipt['fallback'] {
  if (asked?.groupId !== undefined) {
    return landed === asked.groupId ? undefined : anchored ? 'anchor-group' : 'active-group'
  }
  return asked?.afterTabId !== undefined && !anchored ? 'active-group' : undefined
}

export abstract class OrcaRuntimeWithMainLayoutAgentLaunchTabs extends OrcaRuntimeWithCloseStructuredAgentSessionTab {
  protected abstract getPtyRecordForPaneKey(
    paneKey: string,
    context?: TerminalIdentityReadContext
  ): RuntimePtyWorktreeRecord | null

  abstract reportAgentLaunchPaneVerdict(
    pane: AgentLaunchPaneAddress,
    verdict: AgentLaunchPaneVerdict
  ): void

  protected readonly localChatTabs = new LocalChatTabs({
    snapshots: this.mobileSessionTabsByWorktree,
    tryGetHostId: (worktreeId) => this.workspaceSessions.tryGetHostId(worktreeId),
    publish: (worktreeId, snapshot) =>
      this.emitMobileSessionTabsSnapshot(this.storeMobileSessionSnapshot(worktreeId, snapshot))
  })

  retireStructuredAgentSessionTabFromSnapshot(
    sessionId: string,
    expectedTabId?: string,
    expectedWorktreeId?: string
  ): boolean {
    return this.localChatTabs.retire(sessionId, expectedTabId, expectedWorktreeId)
  }

  currentLocalStructuredSessionPresentation(
    sessionId: string
  ): { worktreeId: string; tabId: string } | null {
    return this.localChatTabs.presentation(sessionId)
  }

  hasPublishedStructuredAgentSessionTab(
    workspaceId: string,
    sessionId: string,
    expectedTabId?: string | null
  ): boolean {
    return this.localChatTabs.isPublished(workspaceId, sessionId, expectedTabId)
  }

  isActiveStructuredAgentSessionTab(workspaceId: string, sessionId: string): boolean {
    return this.localChatTabs.isActive(workspaceId, sessionId)
  }

  canSaveMainLayout(): boolean {
    return typeof this.store?.applyLayoutCommand === 'function'
  }

  /** The window follows a listed active chat only on its own intent (#5435), so a focused launch names it.
   *  `inPlace` selects it in its own workspace while the window stays where it is. */
  focusLaunchedChatInHostWindow(
    worktreeId: string,
    sessionId: string,
    options: FocusEditorTabOptions = { userInitiated: true }
  ): void {
    const tabId = structuredAgentSessionHostTabId(sessionId)
    this.windowNotifierFor(worktreeId)?.focusEditorTab?.(tabId, worktreeId, options)
  }

  /** Whether a running process holds this pane now: such a pane is attached to, never launched into. */
  hasLiveTerminalForPaneKey(paneKey: string, context?: TerminalIdentityReadContext): boolean {
    return this.getLivePtyIdForPaneKey(paneKey, context) !== null
  }

  getLivePtyIdForPaneKey(paneKey: string, context?: TerminalIdentityReadContext): string | null {
    const pty = this.getPtyRecordForPaneKey(paneKey, context)
    if (!pty) {
      return null
    }
    // Main's bound terminal may survive listing gaps; only certified exit frees its pane.
    const live = this.getPtyLivenessVerdict(pty.ptyId)?.status !== 'exited'
    return live ? pty.ptyId : null
  }

  /** A launch that laid out this pane spawns its own agent there; main's start of the pane waits for it rather than racing a second agent in. */
  protected override async startRestoredPaneTerminal(
    target: RestoredPane,
    plan: RestoredPaneStartPlan,
    startTrigger: RestoredPaneTrigger
  ): Promise<StartedPty> {
    // As the window's spawn gate: an explicit Restart replaces the pane's terminal rather than waiting on its launch.
    if (startTrigger.trackAsWindowStart) {
      const started = await super.startRestoredPaneTerminal(target, plan, startTrigger)
      // Its agent replaces a failed launch's, so later starts of the pane (wake, mail, CLI) are not refused.
      forgetFailedAgentLaunches(target.worktreeId, { kind: 'pane', ...target })
      return started
    }
    const paneKey = makePaneKey(target.tabId, target.leafId)
    const launch = resolveAgentLaunchPaneVerdict(
      { worktreeId: target.worktreeId, paneKey },
      (key) => this.hasLiveTerminalForPaneKey(key)
    )
    if (launch) {
      const verdict = await launch
      // As the window's spawn gate: the view hears the launch's outcome, not only a refusal.
      this.reportAgentLaunchPaneVerdict(target, verdict)
      if (verdict.kind !== 'proceed') {
        throw new Error(AGENT_LAUNCH_PANE_REFUSED_CODE)
      }
      const launched = this.getLivePtyIdForPaneKey(paneKey)
      if (launched) {
        return { id: launched }
      }
    }
    return super.startRestoredPaneTerminal(target, plan, startTrigger)
  }

  /** Whether main's layout holds the tab's workspace, so main writes the tab itself. */
  private ownsLaunchTab(worktreeId: string, tabId: string): boolean {
    const hostId = this.getWorkspaceSessionHostIdForTab(worktreeId, tabId)
    return Boolean(
      this.store?.applyLayoutCommand && parseExecutionHostId(hostId)?.kind !== 'runtime'
    )
  }

  private groupOfTab(worktreeId: string, tabId: string): string | undefined {
    return this.getWorkspaceSessionForWorktree(worktreeId)?.unifiedTabs?.[worktreeId]?.find(
      (tab) => tab.entityId === tabId
    )?.groupId
  }

  /** The launch's tab in main's layout; null for a workspace main does not own (today's path). */
  publishAgentLaunchTabInMainLayout(
    request: Omit<AgentLaunchTabPublishRequest, 'requestId'>
  ): Promise<AgentLaunchTabPublished> | null {
    const { worktreeId, tabId, leafId, placement } = request
    if (!this.ownsLaunchTab(worktreeId, tabId)) {
      return null
    }
    const existed = this.groupOfTab(worktreeId, tabId) !== undefined
    return this.applyLayoutCommand({
      type: 'createTerminalTab',
      workspace: worktreeId,
      tabId,
      leafId,
      viewMode: request.viewMode,
      ...(placement?.groupId ? { groupId: placement.groupId } : {}),
      ...(placement?.afterTabId ? { afterTabId: placement.afterTabId } : {}),
      creation: { launchAgent: request.launchAgent }
    }).then((reply) => {
      if (!reply.ok) {
        throw new Error(reply.code)
      }
      const landed = this.groupOfTab(worktreeId, tabId)
      if (!landed) {
        throw new Error('agent_launch_tab_unplaced')
      }
      this.showLaunchTabInWindow(request, { frameSeq: reply.frameSeq, created: !existed })
      // A retry naming the same tab finds it: the launch made no tab, so it takes none back.
      if (existed) {
        return { tabId, created: false, placement: { groupId: landed } }
      }
      const anchored =
        placement?.afterTabId !== undefined &&
        this.groupOfTab(worktreeId, placement.afterTabId) === landed
      const fallback = placementFallback(placement, landed, anchored)
      return {
        tabId,
        created: true,
        placement: { groupId: landed, ...(fallback ? { fallback } : {}) }
      }
    })
  }

  /** Keep window-owned launch outcome, copyable prompt and viewer rules while main owns the tab. */
  private showLaunchTabInWindow(
    request: Omit<AgentLaunchTabPublishRequest, 'requestId'>,
    shownByMain: NonNullable<AgentLaunchTabPublishRequest['shownByMain']>
  ): void {
    if (
      !windowOwns(request.worktreeId) ||
      !this.notifier?.publishAgentLaunchTab ||
      !this.hasAuthoritativeWindow()
    ) {
      return
    }
    // Window display is advisory; launch never waits or fails on it.
    void this.notifier
      .publishAgentLaunchTab({ ...request, shownByMain })
      .catch((error: unknown) => {
        console.warn('[agent-launch] the window did not keep the launch tab main wrote', error)
      })
  }

  /** Withdraw main-owned launch panes, closing the tab for its last pane; false leaves unowned workspaces to window cleanup. */
  withdrawAgentLaunchPaneInMainLayout(pane: AgentLaunchPaneAddress): boolean {
    if (!this.ownsLaunchTab(pane.worktreeId, pane.tabId)) {
      return false
    }
    // The verdict is a report: a failed take-back leaves an idle pane, never a failed launch.
    const takingBack = this.takeBackLaunchPane(pane)
    // Both steps, close and its last-pane fallback, count as the withdrawing request's write.
    noteRequestWrite(takingBack)
    void takingBack.catch((error: unknown) => {
      console.warn('[agent-launch] could not take back a withdrawn launch pane', error)
    })
    return true
  }

  private async takeBackLaunchPane(pane: AgentLaunchPaneAddress): Promise<void> {
    const { worktreeId: workspace, tabId, leafId } = pane
    const reply = await this.applyLayoutCommand({ type: 'closePane', workspace, tabId, leafId })
    // A pane close keeps a tab's last pane; that pane goes with its tab.
    if (!reply.ok && reply.code === 'last_pane') {
      await this.applyLayoutCommand({
        type: 'closeTabs',
        workspace,
        tabIds: [tabId],
        recordClose: 'cleanup'
      })
    }
  }
}
