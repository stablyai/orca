// Tracks per-partition openFilesByWorktree reference identity so non-editor session writes skip WindowLayoutSubscriptionPool.noteDraftWrite.

import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { ProjectionStore } from './projected-layout-partition'

function isEmptyRecord(value: Readonly<Record<string, unknown>> | undefined): boolean {
  if (!value) {
    return true
  }
  for (const _ in value) {
    return false
  }
  return true
}

export class OpenFilesDraftChangeTracker {
  private readonly lastByHost = new Map<
    WorkspaceSessionPartitionId,
    WorkspaceSessionState['openFilesByWorktree'] | undefined
  >()

  clear(): void {
    this.lastByHost.clear()
  }

  seed(store: ProjectionStore | null): void {
    this.lastByHost.clear()
    if (!store) {
      return
    }
    const hostIds =
      store.getAllWorkspaceSessionPartitionIds?.() ?? store.getWorkspaceSessionHostIds?.() ?? []
    for (const hostId of hostIds) {
      this.lastByHost.set(hostId, store.getWorkspaceSession?.(hostId)?.openFilesByWorktree)
    }
  }

  hasChange(store: ProjectionStore | null, hostId: WorkspaceSessionPartitionId | null): boolean {
    if (!store) {
      return true
    }
    if (hostId !== null) {
      const prev = this.lastByHost.get(hostId)
      const next = store.getWorkspaceSession?.(hostId)?.openFilesByWorktree
      this.lastByHost.set(hostId, next)
      return prev !== next && !(isEmptyRecord(prev) && isEmptyRecord(next))
    }
    const hostIds =
      store.getAllWorkspaceSessionPartitionIds?.() ?? store.getWorkspaceSessionHostIds?.() ?? []
    const active = new Set<WorkspaceSessionPartitionId>(hostIds)
    let changed = false
    for (const [trackedHost, prev] of this.lastByHost) {
      if (!active.has(trackedHost)) {
        this.lastByHost.delete(trackedHost)
        if (!isEmptyRecord(prev)) {
          changed = true
        }
      }
    }
    for (const id of hostIds) {
      const prev = this.lastByHost.get(id)
      const next = store.getWorkspaceSession?.(id)?.openFilesByWorktree
      this.lastByHost.set(id, next)
      if (prev !== next && !(isEmptyRecord(prev) && isEmptyRecord(next))) {
        changed = true
      }
    }
    return changed
  }
}
