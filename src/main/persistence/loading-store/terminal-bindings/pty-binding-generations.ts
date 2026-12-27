import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'

/** In-memory binding generations advance on bind, retirement or rollback, including same-ID respawns; moves/removals do not. */
export class PtyBindingGenerations {
  private readonly byHost = new Map<
    WorkspaceSessionPartitionId,
    { version: number; byLeaf: Map<string, number> }
  >()
  private totalVersion = 0

  bump(hostId: WorkspaceSessionPartitionId, leafId: string): void {
    let host = this.byHost.get(hostId)
    if (!host) {
      host = { version: 0, byLeaf: new Map() }
      this.byHost.set(hostId, host)
    }
    host.byLeaf.set(leafId, (host.byLeaf.get(leafId) ?? 0) + 1)
    host.version += 1
    this.totalVersion += 1
  }

  /** Undefined until this process writes the pane binding. */
  of(hostId: WorkspaceSessionPartitionId, leafId: string): number | undefined {
    return this.byHost.get(hostId)?.byLeaf.get(leafId)
  }

  /** Generations by leaf; undefined when no leaf on `hostId` has been bumped. */
  forHost(hostId: WorkspaceSessionPartitionId): ReadonlyMap<string, number> | undefined {
    return this.byHost.get(hostId)?.byLeaf
  }

  /** Advances on every bump, on `hostId` when given; 0 until the first. */
  version(hostId?: WorkspaceSessionPartitionId): number {
    return hostId === undefined ? this.totalVersion : (this.byHost.get(hostId)?.version ?? 0)
  }
}
