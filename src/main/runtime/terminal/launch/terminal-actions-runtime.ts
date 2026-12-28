import { OrcaRuntimeWithStopExplicitlyClosedTabPtys } from '../../session-tabs/terminal-retirement/explicit-terminal-close-stops'
import { TerminalFocus } from '../focus/terminal-focus'
import { getLatestPtyTitle } from '../../workspaces/process-listing/runtime-worktree-status-projection'
import { TerminalNames } from '../title/terminal-names'
import { MainPaneSplits } from './main-pane-splits'
import { TerminalSplits } from './terminal-splits'
import { PtyTerminalSplits } from './pty-terminal-splits'
import { ClaudeAgentTeamLeads } from './claude-agent-team-leads'
import { LaunchedAgentForegrounds } from '../wait/launched-agent-foregrounds'
import { MailForeground } from '../../orchestration/mailbox/routing/mail-foreground'
import { captureDesktopBrowserBridgeRequesterPin } from '../../desktop-browser-bridge/desktop-browser-bridge-requester'
import type { TerminalDeliveryRecheck } from '../wait/terminal-delivery-recheck'
import type { RuntimeTerminalSplit } from '#shared/terminal/runtime/runtime-terminal-contracts'
import type { LaunchedAgentForeground } from '../wait/launched-agent-foreground'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'

/** What callers do to one running terminal: focus, name, split it, or ask which agent is in front. */
export abstract class OrcaRuntimeWithTerminalActions extends OrcaRuntimeWithStopExplicitlyClosedTabPtys {
  readonly terminalFocus = new TerminalFocus({
    getLivePtyForHandle: (handle) => this.getLivePtyForHandle(handle),
    getLiveLeafForHandle: (handle) => this.getLiveLeafForHandle(handle),
    assertGraphReady: () => this.graphAuthority.assertReady(),
    paneOfPty: (pty) => this.paneOfPty(pty),
    tabWorkspaceOf: (pty) => this.tabWorkspaceOf(pty),
    titleOf: (pty) =>
      this.getPtyManualTitle(pty) ?? getLatestPtyTitle(this.terminalTitles.ptyDisplayRecord(pty)),
    getNotifier: () => this.notifier
  })

  private readonly terminalNames = new TerminalNames(
    {
      getNotifier: () => this.notifier,
      getLeaves: () => this.leaves,
      getLivePtyForHandle: (handle) => this.getLivePtyForHandle(handle),
      getLiveLeafForHandle: (handle) => this.getLiveLeafForHandle(handle),
      assertGraphReady: () => this.graphAuthority.assertReady(),
      hasAuthoritativeWindow: () => this.hasAuthoritativeWindow(),
      paneOfPty: (pty) => this.paneOfPty(pty),
      touchMobileSessionSnapshotsForPty: (ptyId) => this.touchMobileSessionSnapshotsForPty(ptyId)
    },
    this.mainLayoutRenames,
    this.savedHeadlessTabs,
    this.publishedHeadlessTabs
  )

  private readonly mainPaneSplits = new MainPaneSplits(
    {
      getPtyController: () => this.ptyController,
      getStore: () => this.store,
      resolveLaunchScope: (...args) => this.resolveTerminalWorkspaceLaunchScope(...args),
      createHandle: () => this.createPreAllocatedTerminalHandle(),
      getWorkspaceSession: (worktreeId) => this.getWorkspaceSessionForWorktree(worktreeId),
      getSessionHostIdsForTab: (worktreeId, tabId) =>
        this.getWorkspaceSessionHostIdsForTab(worktreeId, tabId),
      applyLayoutCommand: (command) => this.applyLayoutCommand(command)
    },
    this.terminalStarts
  )

  private readonly terminalSplits = new TerminalSplits(
    {
      getLivePty: (handle) => this.getLivePtyForHandle(handle),
      getLiveLeaf: (handle) => this.getLiveLeafForHandle(handle),
      assertGraphReady: () => this.graphAuthority.assertReady(),
      resolveLaunchScope: (...args) => this.resolveTerminalWorkspaceLaunchScope(...args),
      getWorkspaceSession: (worktreeId) => this.getWorkspaceSessionForWorktree(worktreeId),
      getNotifier: () => this.notifier
    },
    this.mainPaneSplits,
    new PtyTerminalSplits(
      {
        getPtyController: () => this.ptyController,
        getStore: () => this.store,
        getNotifier: () => this.notifier,
        resolveLaunchScope: (...args) => this.resolveTerminalWorkspaceLaunchScope(...args),
        createHandle: () => this.createPreAllocatedTerminalHandle(),
        paneOfPty: (pty) => this.paneOfPty(pty),
        watchLaunchComposer: (ptyId, agent) => this.watchLaunchComposer(ptyId, agent)
      },
      {
        ...this.terminalStarts,
        splitSources: this.terminalSplitSources,
        pairedRendererTerminals: this.pairedRendererTerminals
      }
    ),
    this.agentLaunchPreparation,
    this.paneWaits
  )

  readonly claudeTeamLeads = new ClaudeAgentTeamLeads(
    {
      terminals: {
        splitTerminal: (handle, opts) => this.splitTerminal(handle, opts),
        allocateTerminalHandle: () => this.createPreAllocatedTerminalHandle(),
        readTerminal: (handle, opts) => this.readTerminal(handle, opts),
        sendTerminal: (handle, action, options) => this.sendTerminal(handle, action, options),
        focusTerminal: (handle) => this.terminalFocus.focus(handle),
        closeTerminal: (handle) => this.closeTerminal(handle),
        showTerminal: (handle) => this.showTerminal(handle)
      },
      getHandleForPaneKey: (paneKey) => this.getTerminalHandleForPaneKey(paneKey),
      getHandleRecord: (handle) => this.handles.get(handle),
      getLivePty: (handle) => this.getLivePtyForHandle(handle),
      getLiveLeaf: (handle) => this.getLiveLeafForHandle(handle),
      getPty: (ptyId) => this.ptysById.get(ptyId),
      getLivenessVerdict: (ptyId) => this.getPtyLivenessVerdict(ptyId)
    },
    this.claudeAgentTeams,
    this.prepareClaudeAuth
  )

  protected readonly launchedAgentForegrounds = new LaunchedAgentForegrounds(
    {
      getPty: (ptyId) => this.ptysById.get(ptyId),
      getPtyController: () => this.ptyController,
      getOutputSequence: (ptyId) => this.getPtyOutputSequence(ptyId),
      getLifecycleGeneration: (ptyId) => this.ptyGenerations.of(ptyId)
    },
    this.reattachedAgentStatus
  )

  protected readonly mailForeground = new MailForeground(
    {
      getPty: (ptyId) => this.ptysById.get(ptyId),
      getPtyController: () => this.ptyController,
      getOutputSequence: (ptyId) => this.getPtyOutputSequence(ptyId),
      getPaneAgent: (ptyId) => this.getPaneTerminalAgent(ptyId),
      readLaunchedAgentForeground: (ptyId, agent) => this.readLaunchedAgentForeground(ptyId, agent),
      getDeliveryRecheck: () => this.deliveryRecheck
    },
    {
      checkPresence: (paneKey) => this.checkHookAgentPresenceFn?.(paneKey),
      observed: (paneKey) => this.readObservedAgentStatusPaneIdentityFn(paneKey),
      paneIdentity: (paneKey) => this.readPaneAgentIdentity(paneKey, null)
    },
    this.ptyPaneKeys,
    this.tuiIdleEvidenceSource,
    this.screenIdle
  )

  protected abstract readonly deliveryRecheck: TerminalDeliveryRecheck

  async splitTerminal(...args: Parameters<TerminalSplits['split']>): Promise<RuntimeTerminalSplit> {
    const pinBridge = captureDesktopBrowserBridgeRequesterPin(this)
    const split = await this.terminalSplits.split(...args)
    this.terminalActivity.noteSplit(split)
    pinBridge({ kind: 'terminal', id: split.handle }, args[0])
    return split
  }

  /** `terminal.split` from a view that names its pane. */
  async splitTerminalPane(
    ...args: Parameters<MainPaneSplits['splitNamed']>
  ): Promise<RuntimeTerminalSplit> {
    const pinBridge = captureDesktopBrowserBridgeRequesterPin(this)
    const split = await this.mainPaneSplits.splitNamed(...args)
    this.terminalActivity.noteSplit(split)
    pinBridge({ kind: 'terminal', id: split.handle })
    return split
  }

  renameTerminal(...args: Parameters<TerminalNames['rename']>) {
    return this.terminalNames.rename(...args)
  }

  setPaneTitle(...args: Parameters<TerminalNames['setPaneTitle']>) {
    return this.terminalNames.setPaneTitle(...args)
  }

  launchedAgentTerminalIdentity(ptyId: string): unknown {
    return this.ptysById.get(ptyId)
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

  /** A send may start the probe that then holds its mail; `readTerminalMailHold` knows that hold only after this. */
  async waitForMailHoldVerdict(mailbox: string): Promise<void> {
    const terminal = this.orchestrationMailboxDeliveryTarget.resolveTerminal(mailbox)
    if (terminal) {
      await this.orchestrationMailboxDeliveryTarget.waitForHoldVerdict(terminal.ptyId)
    }
  }
}
