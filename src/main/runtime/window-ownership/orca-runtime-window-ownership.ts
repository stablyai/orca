import {
  LOCAL_EXECUTION_HOST_ID,
  getConnectionExecutionHostId,
  normalizeHostPart,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf
} from '../../../shared/window-ownership/window-claims'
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
          this.getOwnershipLayoutStream().publishOwnerChange(workspaces)
      },
      catalog: createRuntimeWindowOwnershipCatalog({
        getStore: () => this.store,
        getWorkspaceRows: () => this.getOwnershipWorkspaceRows(),
        getPairedServerRows: () => this.getOwnershipPairedServerRows(),
        getCachedResolvedWorktrees: () => this.resolvedWorktrees.peek()?.worktrees,
        getOwnInstallationId: () => this.ownStoreInstallationId
      })
    })
    let stopMembershipWatches: (() => void) | null = null
    this.windowOwnership.setOnHasClaimsChanged((hasClaims) => {
      stopMembershipWatches?.()
      stopMembershipWatches = null
      if (!hasClaims) {
        return
      }
      const unsubRows = this.getOwnershipWorkspaceRows()?.revision.onChange(() =>
        this.windowOwnership.scheduleMembershipReconcile()
      )
      const unsubPaired = this.getOwnershipPairedServerRows()?.revision.onChange(() =>
        this.windowOwnership.scheduleMembershipReconcile()
      )
      const unsubGone = onOwnershipItemGone((event) => this.windowOwnership.itemGone(event))
      stopMembershipWatches = () => {
        unsubRows?.()
        unsubPaired?.()
        unsubGone()
      }
    })
  }

  protected override recordPtyWorktree(
    ptyId: string,
    worktreeId: string,
    state: Parameters<OrcaRuntimeWithClosedTabReopen['recordPtyWorktree']>[2] = {}
  ): RuntimePtyWorktreeRecord {
    const pty = super.recordPtyWorktree(ptyId, worktreeId, state)
    const hostId = getConnectionExecutionHostId(normalizeHostPart(pty.connectionId))
    const ws = workspaceIdentityOf(hostId, pty.worktreeId)
    if (this.windowOwnership.workspaceOfPty(ptyId) !== ws) {
      this.windowOwnership.bindPty(ptyId, ws)
    }
    return pty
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
    this.layoutReadyWindowCounts.set(
      windowKey,
      (this.layoutReadyWindowCounts.get(windowKey) ?? 0) + 1
    )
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

  ownerWindowKeyForWorkspaceKey(workspaceKey: string): string {
    const hostId =
      this.tryGetWorkspaceSessionHostIdForWorktree(workspaceKey) ?? LOCAL_EXECUTION_HOST_ID
    return this.windowOwnership.ownerOf(workspaceIdentityOf(hostId, workspaceKey))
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
      ownsWorkspaceKey: (key) => {
        const hostId = this.tryGetWorkspaceSessionHostIdForWorktree(key)
        if (!hostId) {
          return windowKey === MAIN_WINDOW_KEY
        }
        return this.windowOwnership.ownerOf(workspaceIdentityOf(hostId, key)) === windowKey
      },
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
