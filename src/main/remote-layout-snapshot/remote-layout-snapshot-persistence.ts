import type {
  RemoteLayoutSnapshot,
  RemoteLayoutSnapshotWorkspace
} from '../../shared/remote-runtime/session-graph/remote-layout-snapshot'
import type { StoreRuntimeState } from '../persistence/loading-store/store-runtime-state'
import type { WriteSchedulingOperations } from '../persistence/loading-store/profile-writing/write-scheduling'

const REMOTE_LAYOUT_SAVE_COALESCE_MS = 10_000

type RemoteLayoutSnapshotRuntime = Pick<StoreRuntimeState, 'state' | 'admission' | 'changes'>

function writeSnapshotEntry<T>(entries: Record<string, T>, id: string, value: T): void {
  // Admitted string identities must remain own keys even when named __proto__.
  Object.defineProperty(entries, id, {
    value,
    configurable: true,
    enumerable: true,
    writable: true
  })
}

function cloneSnapshotRecord<T>(
  source: Record<string, T> | undefined,
  omitKey?: string
): Record<string, T> {
  const next: Record<string, T> = {}
  if (!source) {
    return next
  }
  for (const key of Object.keys(source)) {
    if (key !== omitKey) {
      writeSnapshotEntry(next, key, source[key]!)
    }
  }
  return next
}

export class RemoteLayoutSnapshotPersistence {
  private revision = 0
  private readonly workspaceRevisions = new WeakMap<RemoteLayoutSnapshotWorkspace, number>()
  private coalesceTimer: ReturnType<typeof setTimeout> | undefined

  constructor(
    private readonly runtime: RemoteLayoutSnapshotRuntime,
    private readonly scheduling: WriteSchedulingOperations
  ) {}

  get scanRevision(): number {
    return this.revision
  }

  forgetWorkspaceThroughScan(
    environmentId: string,
    worktreeId: string,
    scanRevision: number | undefined
  ): void {
    if (
      scanRevision === undefined ||
      !Number.isSafeInteger(scanRevision) ||
      scanRevision < 0 ||
      scanRevision > this.revision
    ) {
      return
    }
    const workspace = this.getRemoteLayoutSnapshotWorkspace(environmentId, worktreeId)
    if (workspace && (this.workspaceRevisions.get(workspace) ?? 0) <= scanRevision) {
      this.setRemoteLayoutSnapshotWorkspace(environmentId, worktreeId, null, 'now')
    }
  }

  /** Recorder-only lookup; snapshot values are replaced, never mutated. */
  getRemoteLayoutSnapshot(environmentId: string): RemoteLayoutSnapshot | undefined {
    const snapshots = this.runtime.state.remoteLayoutSnapshots
    return snapshots && Object.hasOwn(snapshots, environmentId)
      ? snapshots[environmentId]
      : undefined
  }

  /** Recorder-only lookup; workspace values are replaced, never mutated. */
  getRemoteLayoutSnapshotWorkspace(
    environmentId: string,
    worktreeId: string
  ): RemoteLayoutSnapshotWorkspace | undefined {
    const snapshot = this.getRemoteLayoutSnapshot(environmentId)
    return snapshot && Object.hasOwn(snapshot.workspaces, worktreeId)
      ? snapshot.workspaces[worktreeId]
      : undefined
  }

  getRemoteLayoutSnapshots(
    environmentIds?: ReadonlySet<string>
  ): Record<string, RemoteLayoutSnapshot> {
    const stored = this.runtime.state.remoteLayoutSnapshots ?? {}
    // Drop legacy receivedAt/serverRuntimeId fields when returning snapshots.
    return Object.fromEntries(
      Object.entries(stored)
        .filter(([environmentId]) => !environmentIds || environmentIds.has(environmentId))
        .map(([environmentId, { workspaces }]) => [
          environmentId,
          { workspaces: structuredClone(workspaces) }
        ])
    )
  }

  /** Recorder-only writes; later marks dirty without a timer and persists with the next save/quit flush. */
  setRemoteLayoutSnapshot(
    environmentId: string,
    snapshot: RemoteLayoutSnapshot | null,
    save: 'now' | 'later'
  ): void {
    const snapshots = this.runtime.state.remoteLayoutSnapshots
    const hasExisting = Boolean(snapshots && Object.hasOwn(snapshots, environmentId))
    if (snapshot === null) {
      if (!hasExisting) {
        return
      }
      this.runtime.state.remoteLayoutSnapshots = cloneSnapshotRecord(snapshots, environmentId)
      this.saveRemoteLayoutSnapshots(save, true)
      return
    }
    if (hasExisting && JSON.stringify(snapshots![environmentId]) === JSON.stringify(snapshot)) {
      return
    }
    const nextSnapshots = cloneSnapshotRecord(snapshots)
    // A census can replace the environment without changing this workspace.
    const revision = ++this.revision
    for (const [worktreeId, workspace] of Object.entries(snapshot.workspaces)) {
      const previous = this.getRemoteLayoutSnapshotWorkspace(environmentId, worktreeId)
      const unchanged = previous && JSON.stringify(previous) === JSON.stringify(workspace)
      this.workspaceRevisions.set(
        workspace,
        unchanged ? (this.workspaceRevisions.get(previous) ?? 0) : revision
      )
    }
    writeSnapshotEntry(nextSnapshots, environmentId, snapshot)
    this.runtime.state.remoteLayoutSnapshots = nextSnapshots
    this.saveRemoteLayoutSnapshots(save)
  }

  setRemoteLayoutSnapshotWorkspace(
    environmentId: string,
    worktreeId: string,
    workspace: RemoteLayoutSnapshotWorkspace | null,
    save: 'now' | 'later'
  ): void {
    const snapshots = this.runtime.state.remoteLayoutSnapshots
    const hasEnvironment = Boolean(snapshots && Object.hasOwn(snapshots, environmentId))
    const currentWorkspaces = hasEnvironment ? snapshots![environmentId].workspaces : undefined
    const hasWorkspace = Boolean(currentWorkspaces && Object.hasOwn(currentWorkspaces, worktreeId))
    let nextWorkspaces: Record<string, RemoteLayoutSnapshotWorkspace>
    if (workspace === null) {
      if (!hasWorkspace) {
        return
      }
      nextWorkspaces = cloneSnapshotRecord(currentWorkspaces, worktreeId)
    } else {
      if (
        hasWorkspace &&
        JSON.stringify(currentWorkspaces![worktreeId]) === JSON.stringify(workspace)
      ) {
        return
      }
      nextWorkspaces = cloneSnapshotRecord(currentWorkspaces)
      this.workspaceRevisions.set(workspace, ++this.revision)
      writeSnapshotEntry(nextWorkspaces, worktreeId, workspace)
    }
    const nextSnapshots = cloneSnapshotRecord(snapshots)
    writeSnapshotEntry(nextSnapshots, environmentId, { workspaces: nextWorkspaces })
    this.runtime.state.remoteLayoutSnapshots = nextSnapshots
    this.saveRemoteLayoutSnapshots(save)
  }

  private clearCoalesceTimer(): void {
    if (this.coalesceTimer !== undefined) {
      clearTimeout(this.coalesceTimer)
      this.coalesceTimer = undefined
    }
  }

  private saveRemoteLayoutSnapshots(save: 'now' | 'later', immediate = false): void {
    const { runtime, scheduling } = this
    // Mark dirty immediately so explicit flushes and quit checkpoints never lose the latest frame.
    runtime.changes.markDomains('remoteLayoutSnapshots')
    if (save === 'later') {
      return
    }
    if (immediate) {
      this.clearCoalesceTimer()
      // Save only this domain without waking workspace-session listeners.
      scheduling.scheduleSave(['remoteLayoutSnapshots'])
      return
    }
    if (runtime.admission.isFinalizing) {
      return
    }
    // Record the edit immediately so awaited flushes include structural changes received during a write.
    runtime.changes.recordEdit()
    if (this.coalesceTimer !== undefined || runtime.admission.writesFrozen) {
      return
    }
    this.coalesceTimer = setTimeout(() => {
      this.coalesceTimer = undefined
      if (runtime.admission.isClosed) {
        return
      }
      // Skip scheduling if a flush or another write already persisted the latest snapshot.
      if (
        runtime.changes.dirtyDomains !== null &&
        !runtime.changes.dirtyDomains.has('remoteLayoutSnapshots')
      ) {
        return
      }
      scheduling.scheduleSave(['remoteLayoutSnapshots'])
    }, REMOTE_LAYOUT_SAVE_COALESCE_MS)
    this.coalesceTimer.unref?.()
  }
}
