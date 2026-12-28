import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '#shared/execution-host/execution-host'
import type { RemoteLayoutSnapshotWorkspace } from '#shared/remote-runtime/session-graph/remote-layout-snapshot'
import type { PublishedWorkspaceLayout } from '#shared/workspace-layout/published-layout/workspace-layout-published'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { RemoteServerLayoutManager } from '../../workspace-layout/remote-server-layout-client'

/** Which workspace's tab list changed: `null` means any workspace of that host. A local or SSH
 *  workspace is on the local host. */
export type WorkspaceTabsChange = { executionHostId: string; worktreeId: string | null }
export type WorkspaceTabsChangedListener = (change: WorkspaceTabsChange) => void

type RemoteLayoutSource = Pick<
  RemoteServerLayoutManager,
  'cacheFor' | 'isPureClientOrFrozen' | 'onLayoutCommitted' | 'partitions'
>

/** Lets in-process readers (the plugin host) learn that a workspace's tab list changed, without
 *  joining the paired-client delivery that every subscriber to `onMobileSessionTabsChanged` costs. */
export class WorkspaceTabObservers {
  private readonly listeners = new Set<WorkspaceTabsChangedListener>()

  constructor(
    private readonly getStore: () => RuntimeStore | null,
    private readonly getRemoteServerLayouts?: () => RemoteLayoutSource | undefined
  ) {}

  subscribe(listener: WorkspaceTabsChangedListener): () => void {
    this.listeners.add(listener)
    // A paired server's layout changes in memory as its frames arrive, with or without a save.
    const stopRemote =
      this.getStore()?.parts.remoteLayoutSnapshots?.onRemoteLayoutSnapshotChanged?.(
        (environmentId, worktreeId) =>
          listener({ executionHostId: toRuntimeExecutionHostId(environmentId), worktreeId })
      )
    const stopPureRemote = this.getRemoteServerLayouts?.()?.onLayoutCommitted((environmentId) =>
      listener({ executionHostId: toRuntimeExecutionHostId(environmentId), worktreeId: null })
    )
    return () => {
      this.listeners.delete(listener)
      stopRemote?.()
      stopPureRemote?.()
    }
  }

  /** Live (or offline last-seen) layout for a `layout.remoteClient.v1` paired server. */
  readRemotePublishedLayout(
    environmentId: string,
    worktreeId: string
  ): PublishedWorkspaceLayout | undefined {
    const remote = this.getRemoteServerLayouts?.()
    if (!remote?.isPureClientOrFrozen(environmentId)) {
      return undefined
    }
    const cache = remote.cacheFor(environmentId)
    return cache?.hadLiveSnapshot
      ? cache.get(worktreeId)
      : remote.partitions.readLastSeenWorkspace(environmentId, worktreeId)
  }

  /** A paired server's last tab layout the desktop received; display-only, never a live read. */
  readRemoteLayoutWorkspace(
    environmentId: string,
    worktreeId: string
  ): RemoteLayoutSnapshotWorkspace | undefined {
    // Pure-client servers freeze legacy remoteLayoutSnapshots; never serve stale pre-upgrade tabs.
    if (this.getRemoteServerLayouts?.()?.isPureClientOrFrozen(environmentId)) {
      return undefined
    }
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
