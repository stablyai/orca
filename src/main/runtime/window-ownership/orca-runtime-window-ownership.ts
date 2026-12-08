import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf,
  type WorkspaceIdentity
} from '../../../shared/window-ownership/window-claims'
import type { Worktree } from '../../../shared/worktree/types'
import { savedWorkspaceMembershipState } from '../../persistence/profile-save-domains'
import { onOwnershipItemGone } from '../../persistence/window-ownership-item-gone'
import { OrcaRuntimeWithClosedTabReopen } from '../session-tabs/reopen/closed-tab-reopen-runtime'
import { structuredAgentSessionHostTabId } from '../../../shared/agent-session/view/structured-agent-session-host-tab-id'
import type { FocusEditorTabOptions } from '../client/events/runtime-notifier-contract'
import type { PairedServerRowsProducer } from '../sidebar-inputs/workspace-rows/paired-server-rows-producer'
import type { WorkspaceRowsProducer } from '../sidebar-inputs/workspace-rows/workspace-rows-producer'
import type { RuntimePtyWorktreeRecord } from '../terminal/records/runtime-terminal-state-records'
import type * as WorkspaceLayouts from '../terminal/surface/workspace-layout-stream'
import { createRuntimeWindowOwnershipCatalog } from './runtime-window-ownership-catalog'
import {
  prunePendingWorktreesForItemGone,
  prunePendingWorktreesFromScan,
  watchBotsDisabledForOwnership,
  type CatalogBotGroupRef
} from './runtime-window-ownership-bot-catalog'
import { WindowOwnershipService } from './window-ownership'
import { RuntimeSplitWorkspaces } from './runtime-split-workspace-layout'
import type { LayoutApplyReply } from '../../../shared/workspace-layout/workspace-layout-command-types'
import type {
  LayoutCommandRunOptions,
  WindowLayoutCommand
} from '../terminal/layout/runtime-layout-apply'

/** Adds multi-window ownership, layout-ready tracking, and PTY ownership binding to the runtime. */
export abstract class OrcaRuntimeWithWindowOwnership extends OrcaRuntimeWithClosedTabReopen {
  readonly windowOwnership = new WindowOwnershipService(
    {},
    { onQuitAborted: () => this.restoreHeadlessGraphIfDetached() }
  )
  /** Split workspaces in main: layout reads, `layout.apply` shares, S6/S7 routing and placement (§4). */
  readonly splitWorkspaces = new RuntimeSplitWorkspaces({
    ownership: this.windowOwnership,
    sessionHostOf: (key) => this.tryGetWorkspaceSessionHostIdForWorktree(key),
    readPartition: (hostId) => this.getOwnershipLayoutStream().readPartition(hostId),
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

  protected wireWindowOwnership(getLocalBotGroups?: () => readonly CatalogBotGroupRef[]): void {
    this.windowOwnership.groups.resolveLayoutWorkspace = (key) => this.resolveWorkspaceIdentity(key)
    this.windowOwnership.setPorts({
      layout: {
        publishOwnerChange: (workspaces) =>
          this.getOwnershipLayoutStream().publishOwnerChange(workspaces),
        ...this.splitWorkspaces.layoutPort()
      },
      catalog: createRuntimeWindowOwnershipCatalog({
        getStore: () => this.store,
        getWorkspaceRows: () => this.getOwnershipWorkspaceRows(),
        getPairedServerRows: () => this.getOwnershipPairedServerRows(),
        getCachedResolvedWorktrees: () => this.resolvedWorktrees.peek()?.worktrees,
        refreshResolvedWorktrees: async () => {
          await this.listResolvedWorktrees()
        },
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
        // Desktop builds without WorkspaceRowsProducer keep ownership synced via resolvedWorktrees + client/store events.
        let refreshInFlight = false
        let refreshQueued = false
        const refreshFallbackRows = (): void => {
          if (refreshInFlight) {
            refreshQueued = true
            return
          }
          refreshInFlight = true
          void this.listResolvedWorktrees()
            .then(() => {
              this.prunePendingCreatedWorktreesFromScan()
              this.windowOwnership.scheduleMembershipReconcile()
            })
            .catch(() => {})
            .finally(() => {
              refreshInFlight = false
              if (refreshQueued) {
                refreshQueued = false
                refreshFallbackRows()
              }
            })
        }
        const unsubEvents = this.onClientEvent(
          (event) => {
            if (event.type === 'worktreesChanged' || event.type === 'reposChanged') {
              refreshFallbackRows()
            }
          },
          { consumesTerminalSideEffects: false }
        )
        const unsubStore = this.store?.onStateWritten?.((domains, options) => {
          if (savedWorkspaceMembershipState(domains, options)) {
            this.windowOwnership.scheduleMembershipReconcile()
          }
        })
        if (!this.resolvedWorktrees.peek()) {
          refreshFallbackRows()
        }
        unsubRows = () => {
          unsubEvents()
          unsubStore?.()
        }
      }
      const unsubPaired = this.getOwnershipPairedServerRows()?.revision.onChange(() =>
        this.windowOwnership.scheduleMembershipReconcile()
      )
      const unsubGone = onOwnershipItemGone((event) => {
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
      const unsubLayout = this.getOwnershipLayoutStream().onLayoutOperationCommitted(() =>
        this.windowOwnership.groups.noteLayoutCommitted()
      )
      stopMembershipWatches = () => {
        unsubRows?.()
        unsubPaired?.()
        unsubGone()
        unsubBotsOff()
        unsubLayout()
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
    const identity = workspaceIdentityOf(hostId, normalized.id)
    this.pendingCreatedWorktrees.set(identity, normalized)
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
    run?: Pick<LayoutCommandRunOptions, 'admit' | 'visibility' | 'onApplied' | 'onEffects'>
  ): Promise<LayoutApplyReply> {
    return (
      this.splitWorkspaces.route(command, run) ??
      this.applyRoutedLayoutCommand(command, this.splitWorkspaces.withOwnerPlacement(command, run))
    )
  }

  protected override ownerPlacementVisibilityFor = (command: WindowLayoutCommand) =>
    this.splitWorkspaces.withOwnerPlacement(command, undefined).visibility

  protected abstract applyRoutedLayoutCommand(
    command: WindowLayoutCommand,
    run?: Pick<LayoutCommandRunOptions, 'admit' | 'visibility' | 'onApplied' | 'onEffects'>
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
    } else {
      this.layoutReadyWindowCounts.set(windowKey, next)
    }
  }

  protected override getSecondaryWindowActiveWorkspaces(): readonly {
    readonly hostId: ExecutionHostId
    readonly workspaceKey: string
  }[] {
    const result: { readonly hostId: ExecutionHostId; readonly workspaceKey: string }[] = []
    for (const win of this.windowOwnership.listWindows().windows) {
      if (win.windowKey === MAIN_WINDOW_KEY || !win.live || !win.view.activeWorkspace) {
        continue
      }
      result.push(win.view.activeWorkspace)
    }
    return result
  }

  getKnownWorktreeIdForPty(ptyId: string): string | null {
    return this.ptysById.get(ptyId)?.worktreeId ?? null
  }

  override ownerWindowKeyForWorkspaceKey(workspaceKey: string): string {
    return this.windowOwnership.ownerOf(this.resolveWorkspaceIdentity(workspaceKey))
  }

  override focusLaunchedChatInHostWindow(
    worktreeId: string,
    sessionId: string,
    options: FocusEditorTabOptions = { userInitiated: true }
  ): void {
    const tabId = structuredAgentSessionHostTabId(sessionId)
    const notifier = this.windowNotifierFor(worktreeId)
    notifier?.focusEditorTab?.(tabId, worktreeId, options)
    if (notifier && 'userInitiated' in options) {
      this.windowOwnership.focusSecondaryTabOwner(this.resolveWorkspaceIdentity(worktreeId), tabId)
    }
  }

  /** Read-only layout stream; layout.subscribe is not advertised yet. */
  subscribeWorkspaceLayouts: WorkspaceLayouts.WorkspaceLayoutStream['subscribe'] = (listener) =>
    this.getOwnershipLayoutStream().subscribe(listener)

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
