import type { AcknowledgedWorkspaceSessionEntries } from './workspace-session-acknowledged-entries'
import type { HostSessionRouting, SessionApi } from './workspace-session-host-persistence'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type {
  WorkspaceSessionSetOptions,
  WorkspaceSessionSetResult
} from '#shared/workspace-session/workspace-session-set'
import type {
  WorkspaceSessionPatch,
  WorkspaceSessionState
} from '#shared/workspace-session/workspace-session-state-types'
import { nonLocalHostSessionEntries, type HostSessionSlices } from './workspace-session-host-split'
import type { SessionRelevantField } from './workspace-session'
import { isPureClientPartitionFrozenHost } from '@/runtime/web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'

/** A write main accepted but could not fully apply (a fenced partition): resend these fields later. */
export type SessionWriteOutcome = {
  pendingFields?: readonly SessionRelevantField[]
  /** Main stored none of a partition's whole fields, which is how unsaved texts are sent. */
  isSkipped?: boolean
}

export function planAcknowledgedHostPatch(
  api: SessionApi,
  slices: HostSessionSlices,
  acknowledged: AcknowledgedWorkspaceSessionEntries | undefined,
  routing: HostSessionRouting,
  inputs: readonly SessionRelevantField[],
  patch: WorkspaceSessionPatch
) {
  const hosts = acknowledged && api.patchEntries ? slicedHostIds(slices) : null
  return {
    settleAcknowledgement:
      hosts && acknowledged?.prepareWholeWrite(routing, inputs, patch, hosts, slices)
  }
}

/** The hosts a save writes a partition for: local always, others when it has their slice. */
export function slicedHostIds(slices: HostSessionSlices): Set<ExecutionHostId> {
  return new Set([
    LOCAL_EXECUTION_HOST_ID,
    ...nonLocalHostSessionEntries(slices).map(([hostId]) => hostId)
  ])
}

/** Every partition write finishes before a retry rewrites the same fields; a failure rejects. */
export function settleSessionWrites(
  writes: readonly (Promise<unknown> | null | undefined)[]
): Promise<SessionWriteOutcome | void> {
  const settled = writes.map((write) => write ?? Promise.resolve(undefined))
  return Promise.allSettled(settled).then((results) => {
    const failure = results.find((result) => result.status === 'rejected')
    if (failure) {
      throw failure.reason
    }
    return undefined
  })
}

export type SnapshotSetApi = {
  set: (
    args: WorkspaceSessionState,
    hostId?: ExecutionHostId,
    options?: WorkspaceSessionSetOptions
  ) => Promise<WorkspaceSessionSetResult | void>
}

/** Write full snapshots to each partition; false when main did not store a required partition. */
export async function setSnapshots(
  api: SnapshotSetApi,
  snapshots: readonly {
    state: WorkspaceSessionState
    hostId?: ExecutionHostId
    view?: WorkspaceSessionSetOptions['view']
  }[]
): Promise<boolean> {
  const sets = snapshots.map((s) => api.set(s.state, s.hostId, s.view ? { view: s.view } : {}))
  await settleSessionWrites(sets)
  const results = await Promise.all(sets)
  return !snapshots.some(
    ({ hostId = LOCAL_EXECUTION_HOST_ID }, index) =>
      !isPureClientPartitionFrozenHost(hostId) && results[index]?.status === 'skipped'
  )
}
