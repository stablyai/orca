import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '#shared/execution-host/execution-host'
import type { RemoteLayoutSnapshotWorkspace } from '#shared/remote-runtime/session-graph/remote-layout-snapshot'
import type { RuntimeStore } from '../../construction/runtime-store-contract'

/** Which workspace's tab list changed: `null` means any workspace of that host. A local or SSH
 *  workspace is on the local host. */
export type WorkspaceTabsChange = { executionHostId: string; worktreeId: string | null }
export type WorkspaceTabsChangedListener = (change: WorkspaceTabsChange) => void

/** Lets in-process readers (the plugin host) learn that a workspace's tab list changed, without
 *  joining the paired-client delivery that every subscriber to `onMobileSessionTabsChanged` costs. */
export class WorkspaceTabObservers {
  private readonly listeners = new Set<WorkspaceTabsChangedListener>()

  constructor(private readonly getStore: () => RuntimeStore | null) {}

  subscribe(listener: WorkspaceTabsChangedListener): () => void {
    this.listeners.add(listener)
    // A paired server's layout changes in memory as its frames arrive, with or without a save.
    const stopRemote =
      this.getStore()?.parts.remoteLayoutSnapshots?.onRemoteLayoutSnapshotChanged?.(
        (environmentId, worktreeId) =>
          listener({ executionHostId: toRuntimeExecutionHostId(environmentId), worktreeId })
      )
    return () => {
      this.listeners.delete(listener)
      stopRemote?.()
    }
  }

  /** A paired server's last tab layout the desktop received; display-only, never a live read. */
  readRemoteLayoutWorkspace(
    environmentId: string,
    worktreeId: string
  ): RemoteLayoutSnapshotWorkspace | undefined {
    return this.getStore()?.parts.remoteLayoutSnapshots?.getRemoteLayoutSnapshotWorkspace?.(
      environmentId,
      worktreeId
    )
  }

  notifyLocal(worktreeId: string | null): void {
    for (const listener of this.listeners) {
      try {
        listener({ executionHostId: LOCAL_EXECUTION_HOST_ID, worktreeId })
      } catch {
        // One observer's failure must not stop publication or the others.
      }
    }
  }
}
