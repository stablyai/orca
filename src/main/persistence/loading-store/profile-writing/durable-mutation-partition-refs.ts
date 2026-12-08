import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { invalidateCachedSessionRefs } from '../../../../shared/workspace-layout/persistence/workspace-layout-session-refs-cache'
import {
  savedSessionPartitionIds,
  type WorkspaceSessionPartitionId
} from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { assignWorkspaceSessionPartition } from '../../terminal-topology/pane-ownership/terminal-topology-membership'
import type { PartitionHeldLayout } from '../workspace-sessions/held-layouts'
import type { PrimaryStateWriteOperationsRuntime } from './primary-state-write-runtime'

export type PartitionRefSnapshot = {
  local: WorkspaceSessionState
  remote: Map<WorkspaceSessionPartitionId, WorkspaceSessionState>
  held: Map<WorkspaceSessionPartitionId, PartitionHeldLayout>
}

export function capturePartitionRefs(
  runtime: PrimaryStateWriteOperationsRuntime
): PartitionRefSnapshot {
  const remote = new Map<WorkspaceSessionPartitionId, WorkspaceSessionState>()
  const byHost = runtime.state.workspaceSessionsByHostId
  if (byHost) {
    for (const hostId of savedSessionPartitionIds(byHost)) {
      if (hostId === LOCAL_EXECUTION_HOST_ID) {
        continue
      }
      const session = byHost[hostId]
      if (session !== undefined) {
        remote.set(hostId, session)
      }
    }
  }
  return { local: runtime.state.workspaceSession, remote, held: new Map(runtime.heldLayouts) }
}

export function partitionRefsChanged(
  runtime: PrimaryStateWriteOperationsRuntime,
  before: PartitionRefSnapshot
): boolean {
  if (runtime.state.workspaceSession !== before.local) {
    return true
  }
  const byHost = runtime.state.workspaceSessionsByHostId
  for (const [hostId, session] of before.remote) {
    if (byHost?.[hostId] !== session) {
      return true
    }
  }
  if (runtime.heldLayouts.size !== before.held.size) {
    return true
  }
  for (const [hostId, views] of before.held) {
    if (runtime.heldLayouts.get(hostId) !== views) {
      return true
    }
  }
  return false
}

export function restorePartitionRefs(
  runtime: PrimaryStateWriteOperationsRuntime,
  before: PartitionRefSnapshot
): void {
  if (runtime.state.workspaceSession !== before.local) {
    assignWorkspaceSessionPartition(runtime.state, LOCAL_EXECUTION_HOST_ID, before.local)
    invalidateCachedSessionRefs(LOCAL_EXECUTION_HOST_ID)
  }
  for (const [hostId, session] of before.remote) {
    if (runtime.state.workspaceSessionsByHostId?.[hostId] !== session) {
      assignWorkspaceSessionPartition(runtime.state, hostId, session)
      invalidateCachedSessionRefs(hostId)
    }
  }
  runtime.heldLayouts.clear()
  for (const [hostId, views] of before.held) {
    runtime.heldLayouts.set(hostId, views)
  }
}

export function invalidateChangedPartitionRefs(
  runtime: PrimaryStateWriteOperationsRuntime,
  before: PartitionRefSnapshot
): void {
  if (runtime.state.workspaceSession !== before.local) {
    invalidateCachedSessionRefs(LOCAL_EXECUTION_HOST_ID)
  }
  const byHost = runtime.state.workspaceSessionsByHostId
  const seen = new Set(before.remote.keys())
  for (const hostId of byHost ? savedSessionPartitionIds(byHost) : []) {
    if (hostId !== LOCAL_EXECUTION_HOST_ID) {
      seen.add(hostId)
    }
  }
  for (const hostId of seen) {
    if (byHost?.[hostId] !== before.remote.get(hostId)) {
      invalidateCachedSessionRefs(hostId)
    }
  }
}
