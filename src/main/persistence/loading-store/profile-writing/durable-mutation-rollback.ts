import { isDeepStrictEqual } from 'node:util'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { rollbackWorkspaceSessionAfterFailedAsyncWrite } from '../../restoring-sessions/workspace-session-write-rollback'
import type { PartitionHeldLayout } from '../workspace-sessions/held-layouts'
import type { PrimaryStateWriteOperationsRuntime } from './primary-state-write-runtime'

export type PartitionRefSnapshot = {
  local: WorkspaceSessionState
  remote: Map<WorkspaceSessionPartitionId, WorkspaceSessionState>
  held: Map<WorkspaceSessionPartitionId, PartitionHeldLayout>
}

export type PartitionSessionChange = {
  hostId: WorkspaceSessionPartitionId
  before: WorkspaceSessionState | undefined
  after: WorkspaceSessionState | undefined
}

export type PartitionHeldChange = {
  hostId: WorkspaceSessionPartitionId
  before: PartitionHeldLayout | undefined
  after: PartitionHeldLayout | undefined
}

export function capturePartitionRefs(
  runtime: PrimaryStateWriteOperationsRuntime
): PartitionRefSnapshot {
  const remote = new Map<WorkspaceSessionPartitionId, WorkspaceSessionState>()
  const byHost = runtime.state.workspaceSessionsByHostId
  if (byHost) {
    for (const hostId of Object.keys(byHost)) {
      const session = byHost[hostId]
      if (session !== undefined) {
        remote.set(hostId, session)
      }
    }
  }
  return {
    local: runtime.state.workspaceSession,
    remote,
    held: new Map(runtime.heldLayouts)
  }
}

export function restorePartitionRefs(
  runtime: PrimaryStateWriteOperationsRuntime,
  snapshot: PartitionRefSnapshot
): void {
  runtime.state.workspaceSession = snapshot.local
  if (snapshot.remote.size === 0) {
    if (runtime.state.workspaceSessionsByHostId) {
      runtime.state.workspaceSessionsByHostId = {}
    }
  } else {
    const restored: Record<string, WorkspaceSessionState> = {}
    for (const [hostId, session] of snapshot.remote) {
      restored[hostId] = session
    }
    runtime.state.workspaceSessionsByHostId = restored
  }
  runtime.heldLayouts.clear()
  for (const [hostId, views] of snapshot.held) {
    runtime.heldLayouts.set(hostId, views)
  }
}

export function diffPartitionSessions(
  before: PartitionRefSnapshot,
  after: PartitionRefSnapshot
): PartitionSessionChange[] {
  const changes: PartitionSessionChange[] = []
  if (before.local !== after.local) {
    changes.push({ hostId: LOCAL_EXECUTION_HOST_ID, before: before.local, after: after.local })
  }
  const remoteHosts = new Set([...before.remote.keys(), ...after.remote.keys()])
  for (const hostId of remoteHosts) {
    const prev = before.remote.get(hostId)
    const next = after.remote.get(hostId)
    if (prev !== next) {
      changes.push({ hostId, before: prev, after: next })
    }
  }
  return changes
}

export function diffHeldLayouts(
  before: PartitionRefSnapshot,
  after: PartitionRefSnapshot
): PartitionHeldChange[] {
  const changes: PartitionHeldChange[] = []
  const hosts = new Set([...before.held.keys(), ...after.held.keys()])
  for (const hostId of hosts) {
    const prev = before.held.get(hostId)
    const next = after.held.get(hostId)
    if (prev !== next) {
      changes.push({ hostId, before: prev, after: next })
    }
  }
  return changes
}

function getPartitionSession(
  runtime: PrimaryStateWriteOperationsRuntime,
  hostId: WorkspaceSessionPartitionId
): WorkspaceSessionState | undefined {
  return hostId === LOCAL_EXECUTION_HOST_ID
    ? runtime.state.workspaceSession
    : runtime.state.workspaceSessionsByHostId?.[hostId]
}

function setPartitionSession(
  runtime: PrimaryStateWriteOperationsRuntime,
  hostId: WorkspaceSessionPartitionId,
  session: WorkspaceSessionState | undefined
): void {
  if (hostId === LOCAL_EXECUTION_HOST_ID) {
    if (session !== undefined) {
      runtime.state.workspaceSession = session
      runtime.dirtyProfileStateDomains?.add('workspaceSession')
    }
    return
  }
  const current = runtime.state.workspaceSessionsByHostId ?? {}
  if (session === undefined) {
    if (Object.hasOwn(current, hostId)) {
      const next = { ...current }
      delete next[hostId]
      runtime.state.workspaceSessionsByHostId = next
      runtime.dirtyProfileStateDomains?.add('workspaceSessionsByHostId')
    }
    return
  }
  runtime.state.workspaceSessionsByHostId = { ...current, [hostId]: session }
  runtime.dirtyProfileStateDomains?.add('workspaceSessionsByHostId')
}

function setPartitionHeld(
  runtime: PrimaryStateWriteOperationsRuntime,
  hostId: WorkspaceSessionPartitionId,
  views: PartitionHeldLayout | undefined
): void {
  if (views === undefined) {
    runtime.heldLayouts.delete(hostId)
  } else {
    runtime.heldLayouts.set(hostId, views)
  }
}

export type RollbackableBatchItem = {
  rollback?: () => void
  sessionChanges: readonly PartitionSessionChange[]
  heldChanges: readonly PartitionHeldChange[]
}

/**
 * Unwind a failed batch in reverse order, normalizing deep-equal clone rollbacks back to exact
 * references and falling back to fieldwise session rollback if a later unflagged entry skipped rollback.
 */
export function rollbackBatchItemsInReverse(
  runtime: PrimaryStateWriteOperationsRuntime,
  items: readonly RollbackableBatchItem[]
): void {
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index]!
    if (!item.rollback) {
      continue
    }
    for (const { hostId, after } of item.sessionChanges) {
      const now = getPartitionSession(runtime, hostId)
      if (
        now !== after &&
        after !== undefined &&
        now !== undefined &&
        isDeepStrictEqual(now, after)
      ) {
        setPartitionSession(runtime, hostId, after)
      }
    }
    for (const { hostId, after } of item.heldChanges) {
      const now = runtime.heldLayouts.get(hostId)
      if (now !== after && isDeepStrictEqual(now, after)) {
        setPartitionHeld(runtime, hostId, after)
      }
    }
    const preSessions = new Map(
      item.sessionChanges.map(({ hostId }) => [hostId, getPartitionSession(runtime, hostId)])
    )
    item.rollback()
    for (const { hostId, before, after } of item.sessionChanges) {
      const now = getPartitionSession(runtime, hostId)
      if (now === before) {
        continue
      }
      if (before !== undefined && now !== undefined && isDeepStrictEqual(now, before)) {
        setPartitionSession(runtime, hostId, before)
        continue
      }
      const pre = preSessions.get(hostId)
      if (now === pre && pre !== after && after !== undefined && now !== undefined) {
        const undone = rollbackWorkspaceSessionAfterFailedAsyncWrite(
          before ?? getDefaultWorkspaceSession(),
          after,
          now
        )
        if (undone !== now) {
          setPartitionSession(runtime, hostId, undone)
        }
      }
    }
    for (const { hostId, before } of item.heldChanges) {
      const now = runtime.heldLayouts.get(hostId)
      if (now !== before && isDeepStrictEqual(now, before)) {
        setPartitionHeld(runtime, hostId, before)
      }
    }
  }
}
