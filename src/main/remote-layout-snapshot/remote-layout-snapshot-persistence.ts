import type {
  RemoteLayoutSnapshot,
  RemoteLayoutSnapshotWorkspace
} from '../../shared/remote-runtime/session-graph/remote-layout-snapshot'
import type { StoreRuntimeState } from '../persistence/loading-store/store-runtime-state'
import type { WriteSchedulingOperations } from '../persistence/loading-store/profile-writing/write-scheduling'
import { scheduleSave } from '../persistence/loading-store/profile-writing/write-scheduling'

const REMOTE_LAYOUT_SAVE_COALESCE_MS = 10_000

type RemoteLayoutSnapshotRuntime = Pick<
  StoreRuntimeState,
  | 'state'
  | 'dirtyProfileStateDomains'
  | 'quitFlushStarted'
  | 'profileMaintenancePending'
  | 'writeGeneration'
  | 'writesFrozen'
>

const remoteLayoutSnapshotPersistenceContext = Symbol('RemoteLayoutSnapshotPersistence')
type RemoteLayoutSnapshotPersistenceContext = {
  runtime: RemoteLayoutSnapshotRuntime
  scheduling: WriteSchedulingOperations
  coalesceTimer: ReturnType<typeof setTimeout> | undefined
  listeners: Set<(environmentId: string, worktreeId?: string) => void>
}

function notifyChanged(
  context: RemoteLayoutSnapshotPersistenceContext,
  environmentId: string,
  worktreeId?: string
): void {
  for (const listener of context.listeners) {
    try {
      listener(environmentId, worktreeId)
    } catch {
      // A failing observer must not block the layout recorder.
    }
  }
}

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

function clearCoalesceTimer(context: RemoteLayoutSnapshotPersistenceContext): void {
  if (context.coalesceTimer !== undefined) {
    clearTimeout(context.coalesceTimer)
    context.coalesceTimer = undefined
  }
}

function saveRemoteLayoutSnapshots(
  context: RemoteLayoutSnapshotPersistenceContext,
  save: 'now' | 'later',
  immediate = false
): void {
  const { runtime, scheduling } = context
  // Mark dirty immediately so explicit flushes and quit checkpoints never lose the latest frame.
  runtime.dirtyProfileStateDomains?.add('remoteLayoutSnapshots')
  if (save === 'later') {
    return
  }
  if (immediate) {
    clearCoalesceTimer(context)
    // Save only this domain without waking workspace-session listeners.
    scheduleSave(scheduling, ['remoteLayoutSnapshots'])
    return
  }
  if (runtime.quitFlushStarted || runtime.profileMaintenancePending) {
    return
  }
  // Advance writeGeneration immediately so awaited flushes include structural changes received during a write.
  runtime.writeGeneration += 1
  if (context.coalesceTimer !== undefined || runtime.writesFrozen) {
    return
  }
  context.coalesceTimer = setTimeout(() => {
    context.coalesceTimer = undefined
    if (runtime.quitFlushStarted || runtime.profileMaintenancePending || runtime.writesFrozen) {
      return
    }
    // Skip scheduling if a flush or another write already persisted the latest snapshot.
    if (
      runtime.dirtyProfileStateDomains !== null &&
      !runtime.dirtyProfileStateDomains.has('remoteLayoutSnapshots')
    ) {
      return
    }
    scheduleSave(scheduling, ['remoteLayoutSnapshots'])
  }, REMOTE_LAYOUT_SAVE_COALESCE_MS)
  context.coalesceTimer.unref?.()
}

export class RemoteLayoutSnapshotPersistence {
  readonly [remoteLayoutSnapshotPersistenceContext]: RemoteLayoutSnapshotPersistenceContext

  constructor(runtime: RemoteLayoutSnapshotRuntime, scheduling: WriteSchedulingOperations) {
    this[remoteLayoutSnapshotPersistenceContext] = {
      runtime,
      scheduling,
      coalesceTimer: undefined,
      listeners: new Set()
    }
  }

  /** Observe in-memory snapshot changes; callbacks must not throw or block. */
  onRemoteLayoutSnapshotChanged(
    listener: (environmentId: string, worktreeId?: string) => void
  ): () => void {
    const { listeners } = this[remoteLayoutSnapshotPersistenceContext]
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }

  /** Recorder-only lookup; snapshot values are replaced, never mutated. */
  getRemoteLayoutSnapshot(environmentId: string): RemoteLayoutSnapshot | undefined {
    const snapshots =
      this[remoteLayoutSnapshotPersistenceContext].runtime.state.remoteLayoutSnapshots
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
    const stored =
      this[remoteLayoutSnapshotPersistenceContext].runtime.state.remoteLayoutSnapshots ?? {}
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
    const context = this[remoteLayoutSnapshotPersistenceContext]
    const snapshots = context.runtime.state.remoteLayoutSnapshots
    const hasExisting = Boolean(snapshots && Object.hasOwn(snapshots, environmentId))
    if (snapshot === null) {
      if (!hasExisting) {
        return
      }
      context.runtime.state.remoteLayoutSnapshots = cloneSnapshotRecord(snapshots, environmentId)
      notifyChanged(context, environmentId)
      saveRemoteLayoutSnapshots(context, save, true)
      return
    }
    if (hasExisting && JSON.stringify(snapshots![environmentId]) === JSON.stringify(snapshot)) {
      return
    }
    const nextSnapshots = cloneSnapshotRecord(snapshots)
    writeSnapshotEntry(nextSnapshots, environmentId, snapshot)
    context.runtime.state.remoteLayoutSnapshots = nextSnapshots
    notifyChanged(context, environmentId)
    saveRemoteLayoutSnapshots(context, save)
  }

  setRemoteLayoutSnapshotWorkspace(
    environmentId: string,
    worktreeId: string,
    workspace: RemoteLayoutSnapshotWorkspace | null,
    save: 'now' | 'later'
  ): void {
    const context = this[remoteLayoutSnapshotPersistenceContext]
    const snapshots = context.runtime.state.remoteLayoutSnapshots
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
      writeSnapshotEntry(nextWorkspaces, worktreeId, workspace)
    }
    const nextSnapshots = cloneSnapshotRecord(snapshots)
    writeSnapshotEntry(nextSnapshots, environmentId, { workspaces: nextWorkspaces })
    context.runtime.state.remoteLayoutSnapshots = nextSnapshots
    notifyChanged(context, environmentId, worktreeId)
    saveRemoteLayoutSnapshots(context, save)
  }
}
