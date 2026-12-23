import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId
} from '../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import type { Worktree } from '../../../shared/worktree/types'
import { onOwnershipItemGone } from '../../persistence/window-ownership-item-gone'
import { OrcaRuntimeWithClosedTabReopen } from '../session-tabs/reopen/closed-tab-reopen-runtime'
import { structuredAgentSessionHostTabId } from '../../../shared/agent-session/view/structured-agent-session-host-tab-id'
import type { FocusEditorTabOptions } from '../client/events/runtime-notifier-contract'
import type { PairedServerRowsProducer } from '../sidebar-inputs/workspace-rows/paired-server-rows-producer'
import type { WorkspaceRowsProducer } from '../sidebar-inputs/workspace-rows/workspace-rows-producer'
import type { RuntimePtyWorktreeRecord } from '../terminal/records/runtime-terminal-state-records'
import type * as WorkspaceLayouts from '../terminal/surface/workspace-layout-stream'
import { resumeQuitAbortedRuntimeProjection } from '../terminal/surface/main-terminal-surfaces'
import { RemoteServerLayoutManager } from '../workspace-layout/remote-server-layout-client'
import { createRuntimeWindowOwnershipCatalog } from './runtime-window-ownership-catalog'
import { WindowMembershipScan } from './runtime-window-ownership-catalog-rows'
import {
  prunePendingWorktreesForItemGone,
  prunePendingWorktreesFromScan,
  watchBotsDisabledForOwnership,
  watchFallbackOwnershipRows,
  type CatalogBotGroupRef
} from './runtime-window-ownership-bot-catalog'
import { WindowOwnershipService } from './window-ownership'
import { RuntimeSplitWorkspaces } from './runtime-split-workspace-layout'
import type { LayoutApplyReply } from '../../../shared/workspace-layout/workspace-layout-command-types'
import type { BrowserOwnerWindowTarget } from '../browser/commands/browser-command-contracts'
import { resolveBrowserTargetOwnerWindowKey } from './browser-target-window-owner'
import { applyPureClientRemoteLayoutCommand } from './runtime-pure-client-layout-command'
import type {
  RuntimeLayoutApplyRun,
  WindowLayoutCommand
} from '../terminal/layout/runtime-layout-apply'

/** Adds multi-window ownership, layout-ready tracking, and PTY ownership binding to the runtime. */
export abstract class OrcaRuntimeWithWindowOwnership extends OrcaRuntimeWithClosedTabReopen {
  readonly windowOwnership = new WindowOwnershipService(
    {},
    {
      onQuitAborted: () =>
        resumeQuitAbortedRuntimeProjection(this, this.getOwnershipLayoutStream(), () =>
          this.restoreHeadlessGraphIfDetached()
        )
    }
  )
  readonly remoteServerLayouts = new RemoteServerLayoutManager((windowKey, ws) =>
    this.windowOwnership.shareOf(windowKey, ws)
  )
  /** Split workspaces in main: layout reads, `layout.apply` shares, S6/S7 routing and placement (§4). */
  readonly splitWorkspaces = new RuntimeSplitWorkspaces({
    ownership: this.windowOwnership,
    sessionHostOf: (key) => this.tryGetWorkspaceSessionHostIdForWorktree(key),
    readPartition: (hostId) => this.getOwnershipLayoutStream().readPartition(hostId),
    remoteLayouts: () => this.remoteServerLayouts,
    resolveWorkspace: (key) => this.resolveWorkspaceIdentity(key),
    apply: (command, run) => this.applySplitWorkspaceCommand(command, run)
  })
  private ownStoreInstallationId: string | undefined
  private readonly pendingCreatedWorktrees = new Map<WorkspaceIdentity, Worktree>()
  private readonly layoutReadyWindowCounts = new Map<string, number>()
  private readonly layoutReadyListeners = new Set<(windowKey: string) => void>()

  protected abstract getOwnershipLayoutStream(): WorkspaceLayouts.WorkspaceLayoutStream
  protected abstract getOwnershipWorkspaceRows(): WorkspaceRowsProducer | null
  protected abstract getOwnershipPairedServerRows(): PairedServerRowsProducer | null

  protected override isFrozenForQuit(): boolean {
    return this.windowOwnership.isFrozenForQuit()
  }

  protected setOwnStoreInstallationId(id: string): void {
    if (this.ownStoreInstallationId === id) {
      return
    }
    this.ownStoreInstallationId = id
    if (this.windowOwnership.claimsSnapshot().claims.length > 0) {
      this.windowOwnership.scheduleMembershipReconcile()
    }
  }

  protected override isPureClientPartitionExcluded(hostId: string): boolean {
    return this.remoteServerLayouts.isPartitionExcludedFromLocalCaches(hostId)
  }

  protected wireWindowOwnership(getLocalBotGroups?: () => readonly CatalogBotGroupRef[]): void {
    this.remoteServerLayouts.partitions.onExclusionChanged((hostId) =>
      this.getOwnershipLayoutStream().invalidatePartitionExclusion(hostId)
    )
    this.windowOwnership.groups.resolveLayoutWorkspace = (key) => this.resolveWorkspaceIdentity(key)
    const membershipScan = new WindowMembershipScan()
    this.windowOwnership.setPorts({
      layout: {
        publishOwnerChange: (workspaces) => {
          this.getOwnershipLayoutStream().publishOwnerChange(workspaces)
          this.remoteServerLayouts.publishOwnerChange(workspaces)
        },
        reportedEditorFiles: (key, id) => this.windowPublishers.views.editorFilesForWindow(key, id),
        isOutdatedHost: this.remoteServerLayouts.isOutdatedHost,
        ...this.splitWorkspaces.layoutPort()
      },
      catalog: createRuntimeWindowOwnershipCatalog({
        membershipScan,
        getStore: () => this.store,
        getWorkspaceRows: () => this.getOwnershipWorkspaceRows(),
        getPairedServerRows: () => this.getOwnershipPairedServerRows(),
        getRemoteServerLayouts: () => this.remoteServerLayouts,
        getCachedResolvedWorktrees: () => this.resolvedWorktrees.peek()?.worktrees,
        refreshResolvedWorktrees: () => this.listResolvedWorktrees(),
        getPendingCreatedWorktrees: () => this.pendingCreatedWorktrees,
        getOwnInstallationId: () => this.ownStoreInstallationId,
        areBotsEnabled: () => this.bots.enabled(),
        getPairedBotRosters: () => this.pairedBotRosters.lastRead(),
        getLocalBotGroups
      })
    })
    for (const pty of this.ptysById.values()) {
      this.onPtyWorkspaceAssigned(pty)
    }

    let stopMembershipWatches: (() => void) | null = null
    this.windowOwnership.setOnHasClaimsChanged((hasClaims) => {
      stopMembershipWatches?.()
      stopMembershipWatches = null
      if (!hasClaims) {
        membershipScan.clear()
        this.pendingCreatedWorktrees.clear()
        return
      }
      const workspaceRows = this.getOwnershipWorkspaceRows()
      let unsubRows: (() => void) | undefined
      if (workspaceRows) {
        unsubRows = workspaceRows.revision.onChange(() => {
          this.prunePendingCreatedWorktreesFromScan()
          this.windowOwnership.scheduleMembershipReconcile()
        })
        void workspaceRows.ready()
      } else {
        // A scan can finish and be invalidated again before the queued reconcile sees it.
        this.resolvedWorktrees.onInvalidate = (rows) => membershipScan.read(rows)
        unsubRows = watchFallbackOwnershipRows({
          listResolvedWorktrees: () => this.listResolvedWorktrees(),
          hasResolvedWorktrees: () => Boolean(this.resolvedWorktrees.peek()),
          onRefreshed: () => this.prunePendingCreatedWorktreesFromScan(),
          onScheduleReconcile: () => this.windowOwnership.scheduleMembershipReconcile(),
          onClientEvent: (listener, options) => this.onClientEvent(listener, options),
          store: this.store
        })
      }
      const unsubPaired = this.getOwnershipPairedServerRows()?.revision.onChange(() =>
        this.windowOwnership.scheduleMembershipReconcile()
      )
      const unsubGone = onOwnershipItemGone((event) => {
        if (!workspaceRows) {
          membershipScan.remove(event, this.resolvedWorktrees.peek()?.worktrees, this.store)
        }
        prunePendingWorktreesForItemGone(this.pendingCreatedWorktrees, event)
        this.windowOwnership.itemGone(event)
      })
      const unsubBotsOff = watchBotsDisabledForOwnership({
        onClientEvent: (listener, options) => this.onClientEvent(listener, options),
        isBotsEnabled: () => this.bots.enabled(),
        onBotsDisabled: () => {
          void this.windowOwnership.dropAllBotClaims()
        }
      })
      // S5 prunes and §3.4's chip rebroadcast run after layout writes, only while windows hold claims.
      const onCommitted = (): void => this.windowOwnership.groups.noteLayoutCommitted()
      const unsubLayout = this.getOwnershipLayoutStream().onLayoutOperationCommitted(onCommitted)
      const unsubRemoteLayout = this.remoteServerLayouts.onLayoutCommitted(onCommitted)
      stopMembershipWatches = () => {
        this.resolvedWorktrees.onInvalidate = undefined
        unsubRows?.()
        unsubPaired?.()
        unsubGone()
        unsubBotsOff()
        unsubLayout()
        unsubRemoteLayout()
      }
    })
  }

  /**
   * Register a newly created or re-created worktree with ownership immediately (before the async git scan
   * refreshes WorkspaceRowsProducer) so PTY binding and ownerWindowKey reflect its project window right away.
   */
  override async noteWorkspaceCreated(worktree: Worktree): Promise<void> {
    if (!this.windowOwnership.hasSecondaryClaims()) {
      return
    }
    const hostId = normalizeExecutionHostId(worktree.hostId) ?? LOCAL_EXECUTION_HOST_ID
    const normalized = worktree.hostId === hostId ? worktree : { ...worktree, hostId }
    this.pendingCreatedWorktrees.set(workspaceIdentityOf(hostId, normalized.id), normalized)
    await this.windowOwnership.reconcileCreatedWorktree(
      hostId,
      normalized.id,
      normalized.instanceId
    )
  }

  private prunePendingCreatedWorktreesFromScan(): void {
    prunePendingWorktreesFromScan(
      this.pendingCreatedWorktrees,
      this.getOwnershipWorkspaceRows()?.resolvedWorktrees() ??
        this.resolvedWorktrees.peek()?.worktrees
    )
  }

  /** Read this runtime's own ownership table (N1; overrides OrcaRuntimeWithSidebarTemporal when active). */
  protected resolveWorkspaceOwner(ws: WorkspaceIdentity, tabId?: string | null): string {
    return this.windowOwnership.groups.ownerOfTab(ws, tabId)
  }

  protected override onPtyWorkspaceAssigned(pty: RuntimePtyWorktreeRecord): void {
    const ws = this.resolveWorkspaceIdentity(pty.worktreeId, { connectionId: pty.connectionId })
    if (this.windowOwnership.workspaceOfPty(pty.ptyId) !== ws) {
      // Only a split workspace needs the tab (§7); the lookup stays off every other spawn.
      const split = this.windowOwnership.groups.isSplitWorkspace(ws)
      const tabId = split ? this.paneOfPty(pty).tabId : null
      this.windowOwnership.bindPty(pty.ptyId, ws, tabId ?? undefined)
    }
  }

  /** Apply a window command; on a split workspace S6/S7 route it and placement follows the owner (§4). */
  applyLayoutCommand(
    command: WindowLayoutCommand,
    run?: RuntimeLayoutApplyRun
  ): Promise<LayoutApplyReply> {
    return (
      this.splitWorkspaces.route(command, run) ??
      applyPureClientRemoteLayoutCommand(
        this.remoteServerLayouts,
        (key) => this.resolveWorkspaceIdentity(key),
        command
      ) ??
      this.applyRoutedLayoutCommand(command, this.splitWorkspaces.withOwnerPlacement(command, run))
    )
  }

  protected override ownerPlacementVisibilityFor = (command: WindowLayoutCommand) =>
    this.splitWorkspaces.withOwnerPlacement(command, undefined).visibility

  protected abstract applyRoutedLayoutCommand(
    command: WindowLayoutCommand,
    run?: RuntimeLayoutApplyRun
  ): Promise<LayoutApplyReply>

  hasLayoutSubscription(windowKey: string): boolean {
    return (this.layoutReadyWindowCounts.get(windowKey) ?? 0) > 0
  }

  onLayoutSubscriptionReady(listener: (windowKey: string) => void): () => void {
    this.layoutReadyListeners.add(listener)
    return () => void this.layoutReadyListeners.delete(listener)
  }

  noteWindowLayoutSubscriptionOpened(windowKey: string): void {
    const previous = this.layoutReadyWindowCounts.get(windowKey) ?? 0
    this.layoutReadyWindowCounts.set(windowKey, previous + 1)
    if (previous === 0) {
      // Rebind PTYs whose workspace already belonged to this window before it opened (F9).
      this.windowOwnership.syncWindowPtyHolders(windowKey)
    }
    for (const listener of this.layoutReadyListeners) {
      listener(windowKey)
    }
  }

  noteWindowLayoutSubscriptionClosed(windowKey: string): void {
    const next = (this.layoutReadyWindowCounts.get(windowKey) ?? 0) - 1
    if (next <= 0) {
      this.layoutReadyWindowCounts.delete(windowKey)
      return
    }
    this.layoutReadyWindowCounts.set(windowKey, next)
  }

  protected override getSecondaryWindowActiveWorkspaces() {
    return this.windowOwnership
      .listWindows()
      .windows.flatMap((win) =>
        win.windowKey !== MAIN_WINDOW_KEY && win.live && win.view.activeWorkspace
          ? [win.view.activeWorkspace]
          : []
      )
  }

  getKnownWorktreeIdForPty(ptyId: string): string | null {
    return this.ptysById.get(ptyId)?.worktreeId ?? null
  }

  override ownerWindowKeyForWorkspaceKey(workspaceKey: string): string {
    return this.windowOwnership.ownerOf(this.resolveWorkspaceIdentity(workspaceKey))
  }

  override ownerWindowKeyForBrowserTarget = (target: BrowserOwnerWindowTarget): string | null =>
    resolveBrowserTargetOwnerWindowKey(this, target, this.store)

  /** Asks the host window as the base method does, then brings forward the secondary window that
   *  owns the chat's tab. Returns whether either window was asked, which is what the base returns. */
  override focusLaunchedChatInHostWindow(
    worktreeId: string,
    sessionId: string,
    options: FocusEditorTabOptions = { userInitiated: true }
  ): boolean {
    const asked = super.focusLaunchedChatInHostWindow(worktreeId, sessionId, options)
    const tabId = structuredAgentSessionHostTabId(sessionId)
    const secondaryWindowFocused =
      Boolean(this.windowNotifierFor(worktreeId) && 'userInitiated' in options) &&
      this.windowOwnership.focusSecondaryTabOwner(this.resolveWorkspaceIdentity(worktreeId), tabId)
    return asked || secondaryWindowFocused
  }

  /** Read-only layout stream; layout.subscribe is not advertised yet. */
  subscribeWorkspaceLayouts: WorkspaceLayouts.WorkspaceLayoutStream['subscribe'] = (...args) =>
    this.getOwnershipLayoutStream().subscribe(...args)

  /** Per-window filtered layout subscription with its own gapless sequence (D7). */
  subscribeWorkspaceLayoutsForWindow(
    windowKey: string,
    listener: Parameters<WorkspaceLayouts.WorkspaceLayoutStream['subscribe']>[0],
    wanted?: (key: string) => boolean
  ): ReturnType<WorkspaceLayouts.WorkspaceLayoutStream['subscribeForWindow']> {
    return this.getOwnershipLayoutStream().subscribeForWindow({
      windowKey,
      shareOf: (key) => this.windowOwnership.shareOf(windowKey, this.resolveWorkspaceIdentity(key)),
      wanted,
      onEvent: listener
    })
  }

  /** Current main-owned layout projection, independent of window availability. */
  get workspaceLayoutReads(): WorkspaceLayouts.WorkspaceLayoutReads {
    return this.getOwnershipLayoutStream()
  }

  /** Answers a layout-changing request once the writes it queued commit, naming the frame that shows them. */
  answerLayoutWrite = <T extends object>(request: () => Promise<T>, windowKey?: string) =>
    this.getOwnershipLayoutStream().replyAfterCommit(request, windowKey)
}
