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
import type { PairedServerRowsProducer } from '../sidebar-inputs/workspace-rows/paired-server-rows-producer'
import type { WorkspaceRowsProducer } from '../sidebar-inputs/workspace-rows/workspace-rows-producer'
import type { RuntimePtyWorktreeRecord } from '../terminal/records/runtime-terminal-state-records'
import type * as WorkspaceLayouts from '../terminal/surface/workspace-layout-stream'
import { createRuntimeWindowOwnershipCatalog } from './runtime-window-ownership-catalog'
import { WindowOwnershipService } from './window-ownership'

/** Adds multi-window ownership, layout-ready tracking, and PTY ownership binding to the runtime. */
export abstract class OrcaRuntimeWithWindowOwnership extends OrcaRuntimeWithClosedTabReopen {
  readonly windowOwnership = new WindowOwnershipService()
  private ownStoreInstallationId: string | undefined
  private readonly pendingCreatedWorktrees = new Map<WorkspaceIdentity, Worktree>()
  private readonly layoutReadyWindowCounts = new Map<string, number>()
  private readonly layoutReadyListeners = new Set<(windowKey: string) => void>()

  protected abstract getOwnershipLayoutStream(): WorkspaceLayouts.WorkspaceLayoutStream
  protected abstract getOwnershipWorkspaceRows(): WorkspaceRowsProducer | null
  protected abstract getOwnershipPairedServerRows(): PairedServerRowsProducer | null

  protected setOwnStoreInstallationId(id: string): void {
    if (this.ownStoreInstallationId === id) {
      return
    }
    this.ownStoreInstallationId = id
    if (this.windowOwnership.claimsSnapshot().claims.length > 0) {
      this.windowOwnership.scheduleMembershipReconcile()
    }
  }

  protected wireWindowOwnership(): void {
    this.windowOwnership.setPorts({
      layout: {
        publishOwnerChange: (workspaces) =>
          this.getOwnershipLayoutStream().publishOwnerChange(workspaces),
        tabIdsOfGroups: (hostId, workspaceKey, groupIds) => {
          const groups =
            this.getOwnershipLayoutStream().readPartition(hostId)?.layout.workspaces[workspaceKey]
              ?.groups ?? []
          return groupIds.flatMap((id) => groups.find((group) => group.id === id)?.tabOrder ?? [])
        }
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
        getOwnInstallationId: () => this.ownStoreInstallationId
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
        if (event.kind === 'workspace') {
          this.pendingCreatedWorktrees.delete(workspaceIdentityOf(event.hostId, event.workspaceKey))
        } else if (event.kind === 'project') {
          for (const [identity, wt] of this.pendingCreatedWorktrees) {
            if (wt.hostId === event.hostId && wt.repoId === event.repoId) {
              this.pendingCreatedWorktrees.delete(identity)
            }
          }
        }
        this.windowOwnership.itemGone(event)
      })
      stopMembershipWatches = () => {
        unsubRows?.()
        unsubPaired?.()
        unsubGone()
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
    if (this.pendingCreatedWorktrees.size === 0) {
      return
    }
    const scanned =
      this.getOwnershipWorkspaceRows()?.resolvedWorktrees() ??
      this.resolvedWorktrees.peek()?.worktrees
    if (!scanned) {
      return
    }
    const scannedByIdentity = new Map<WorkspaceIdentity, Worktree>()
    for (const wt of scanned) {
      const hostId = normalizeExecutionHostId(wt.hostId) ?? LOCAL_EXECUTION_HOST_ID
      scannedByIdentity.set(workspaceIdentityOf(hostId, wt.id), wt)
    }
    for (const [identity, pending] of this.pendingCreatedWorktrees) {
      const scannedRow = scannedByIdentity.get(identity)
      if (
        scannedRow &&
        (pending.instanceId === undefined ||
          scannedRow.instanceId === undefined ||
          scannedRow.instanceId === pending.instanceId)
      ) {
        this.pendingCreatedWorktrees.delete(identity)
      }
    }
  }

  /** Read this runtime's own ownership table (N1; overrides OrcaRuntimeWithSidebarTemporal when active). */
  protected resolveWorkspaceOwner(ws: WorkspaceIdentity): string {
    return this.windowOwnership.ownerOf(ws)
  }

  protected override onPtyWorkspaceAssigned(pty: RuntimePtyWorktreeRecord): void {
    const ws = this.resolveWorkspaceIdentity(pty.worktreeId, { connectionId: pty.connectionId })
    if (this.windowOwnership.workspaceOfPty(pty.ptyId) !== ws) {
      this.windowOwnership.bindPty(pty.ptyId, ws)
    }
  }

  hasLayoutSubscription(windowKey: string): boolean {
    return (this.layoutReadyWindowCounts.get(windowKey) ?? 0) > 0
  }

  onLayoutSubscriptionReady(listener: (windowKey: string) => void): () => void {
    this.layoutReadyListeners.add(listener)
    return () => {
      this.layoutReadyListeners.delete(listener)
    }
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

  /** Read-only layout stream; layout.subscribe is not advertised yet. */
  subscribeWorkspaceLayouts(
    listener: Parameters<WorkspaceLayouts.WorkspaceLayoutStream['subscribe']>[0]
  ): ReturnType<WorkspaceLayouts.WorkspaceLayoutStream['subscribe']> {
    return this.getOwnershipLayoutStream().subscribe(listener)
  }

  /** Per-window filtered layout subscription with its own gapless sequence (D7). */
  subscribeWorkspaceLayoutsForWindow(
    windowKey: string,
    listener: Parameters<WorkspaceLayouts.WorkspaceLayoutStream['subscribe']>[0],
    wanted?: (key: string) => boolean
  ): ReturnType<WorkspaceLayouts.WorkspaceLayoutStream['subscribeForWindow']> {
    return this.getOwnershipLayoutStream().subscribeForWindow({
      windowKey,
      ownsWorkspaceKey: (key) =>
        this.windowOwnership.ownerOf(this.resolveWorkspaceIdentity(key)) === windowKey,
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
