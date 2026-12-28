import type { RemoteLayoutSnapshotWorkspace } from '#shared/remote-runtime/session-graph/remote-layout-snapshot'
import type { RemoteLayoutSnapshotStore } from './remote-layout-snapshot-recorder'

/** The last session tab frames of `layout.remoteClient.v1` servers, in memory only: their saved
 *  layout is the server's own, but it does not say which agent a terminal runs. */
export class LiveRemoteTabFrames implements RemoteLayoutSnapshotStore {
  private readonly byEnvironment = new Map<string, Map<string, RemoteLayoutSnapshotWorkspace>>()
  private readonly listeners = new Set<(environmentId: string, worktreeId: string | null) => void>()

  onChanged(listener: (environmentId: string, worktreeId: string | null) => void): () => void {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }

  getRemoteLayoutSnapshotWorkspace(
    environmentId: string,
    worktreeId: string
  ): RemoteLayoutSnapshotWorkspace | undefined {
    return this.byEnvironment.get(environmentId)?.get(worktreeId)
  }

  setRemoteLayoutSnapshotWorkspace(
    environmentId: string,
    worktreeId: string,
    workspace: RemoteLayoutSnapshotWorkspace | null
  ): void {
    const workspaces = this.byEnvironment.get(environmentId) ?? new Map()
    if (workspace) {
      workspaces.set(worktreeId, workspace)
    } else {
      workspaces.delete(worktreeId)
    }
    this.byEnvironment.set(environmentId, workspaces)
    this.changed(environmentId, worktreeId)
  }

  setRemoteLayoutSnapshot(
    environmentId: string,
    snapshot: { workspaces: Record<string, RemoteLayoutSnapshotWorkspace> } | null
  ): void {
    if (snapshot) {
      this.byEnvironment.set(environmentId, new Map(Object.entries(snapshot.workspaces)))
    } else if (!this.byEnvironment.delete(environmentId)) {
      return
    }
    this.changed(environmentId, null)
  }

  private changed(environmentId: string, worktreeId: string | null): void {
    for (const listener of this.listeners) {
      listener(environmentId, worktreeId)
    }
  }
}
