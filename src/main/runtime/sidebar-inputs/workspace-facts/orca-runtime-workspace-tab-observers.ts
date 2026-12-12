import type { RemoteLayoutSnapshotWorkspace } from '../../../../shared/remote-runtime/session-graph/remote-layout-snapshot'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { OrcaRuntimeWithWorkspaceActivityFacts } from './orca-runtime-workspace-activity-facts'

/** Which workspace's tab list changed: `null` means any workspace of that host. A local or SSH
 *  workspace is on the local host. */
export type WorkspaceTabsChange = { executionHostId: string; worktreeId: string | null }
export type WorkspaceTabsChangedListener = (change: WorkspaceTabsChange) => void

/** Lets in-process readers (the plugin host) learn that a workspace's tab list changed, without
 *  joining the paired-client delivery that every subscriber to `onMobileSessionTabsChanged` costs. */
export abstract class OrcaRuntimeWithWorkspaceTabObservers extends OrcaRuntimeWithWorkspaceActivityFacts {
  private readonly workspaceTabsChangedListeners = new Set<WorkspaceTabsChangedListener>()

  onWorkspaceTabsChanged(listener: WorkspaceTabsChangedListener): () => void {
    this.workspaceTabsChangedListeners.add(listener)
    // A paired server's layout changes in memory as its frames arrive, with or without a save.
    const stopRemote = this.store?.onRemoteLayoutSnapshotChanged?.((environmentId, worktreeId) =>
      listener({ executionHostId: toRuntimeExecutionHostId(environmentId), worktreeId })
    )
    return () => {
      this.workspaceTabsChangedListeners.delete(listener)
      stopRemote?.()
    }
  }

  /** A paired server's last tab layout the desktop received; display-only, never a live read. */
  readRemoteLayoutWorkspace(
    environmentId: string,
    worktreeId: string
  ): RemoteLayoutSnapshotWorkspace | undefined {
    return this.store?.getRemoteLayoutSnapshotWorkspace?.(environmentId, worktreeId)
  }

  private notifyWorkspaceTabsChanged(worktreeId: string | null): void {
    for (const listener of this.workspaceTabsChangedListeners) {
      try {
        listener({ executionHostId: LOCAL_EXECUTION_HOST_ID, worktreeId })
      } catch {
        // One observer's failure must not stop publication or the others.
      }
    }
  }

  protected override notifyMobileSessionTabsChangedNow(
    worktreeId: string,
    changeSequence: number
  ): void {
    super.notifyMobileSessionTabsChangedNow(worktreeId, changeSequence)
    this.notifyWorkspaceTabsChanged(worktreeId)
  }

  protected override notifyMobileSessionTabSnapshots(): void {
    super.notifyMobileSessionTabSnapshots()
    this.notifyWorkspaceTabsChanged(null)
  }

  protected override notifyMobileSessionTabsRemoved(worktreeId: string): void {
    super.notifyMobileSessionTabsRemoved(worktreeId)
    this.notifyWorkspaceTabsChanged(worktreeId)
  }

  protected override emitAbsorbedMobileSessionAliases(
    absorbedAliases: ReadonlyMap<string, readonly string[]>,
    changedWorktrees: Set<string>
  ): void {
    super.emitAbsorbedMobileSessionAliases(absorbedAliases, changedWorktrees)
    for (const worktreeId of absorbedAliases.keys()) {
      this.notifyWorkspaceTabsChanged(worktreeId)
    }
  }

  protected override emitChangedMobileSessionTabWorktrees(
    worktreeIds: Iterable<string>,
    delivery?: 'reconciliation',
    desktopChatOnly?: boolean
  ): void {
    super.emitChangedMobileSessionTabWorktrees(worktreeIds, delivery, desktopChatOnly)
    // Version-only desktop chat repairs do not change the tab list.
    if (delivery === 'reconciliation' && desktopChatOnly) {
      return
    }
    for (const worktreeId of worktreeIds) {
      this.notifyWorkspaceTabsChanged(worktreeId)
    }
  }
}
