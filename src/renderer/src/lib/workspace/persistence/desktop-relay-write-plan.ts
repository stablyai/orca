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
import { ownWorkspaceEntries } from '../ownership/own-workspace-entries'
import type { SessionRelevantField } from './workspace-session'
import {
  hasFrozenPureClientPartitions,
  isPureClientPartitionFrozenHost
} from '@/runtime/web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { flushPureClientDesktopOverlays } from '@/runtime/workspace-layout/server/pure-client-overlay-flush'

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
  flush?: (options?: { unsavedTexts?: boolean }) => Promise<void>
}

const snapshotHasUnsavedDrafts = (state: WorkspaceSessionState): boolean =>
  ownWorkspaceEntries(state.openFilesByWorktree ?? {}).some(([, files]) =>
    files.some((file) => file.dirtyDraftContent !== undefined)
  )

/** Write full snapshots to each partition; false when main did not store a required partition or frozen overlay. */
export async function setSnapshots(
  api: SnapshotSetApi,
  snapshots: readonly {
    state: WorkspaceSessionState
    hostId?: ExecutionHostId
    view?: WorkspaceSessionSetOptions['view']
  }[]
): Promise<boolean> {
  const required = snapshots.map(
    ({ state, hostId = LOCAL_EXECUTION_HOST_ID }) =>
      !isPureClientPartitionFrozenHost(hostId) &&
      (hostId === LOCAL_EXECUTION_HOST_ID || snapshotHasUnsavedDrafts(state))
  )
  const sets = snapshots.map((s) => api.set(s.state, s.hostId, s.view ? { view: s.view } : {}))
  const hasFrozen = hasFrozenPureClientPartitions()
  const overlayFlush = hasFrozen ? flushPureClientDesktopOverlays() : Promise.resolve(true)
  await settleSessionWrites(sets)
  const [results, overlaysOk] = await Promise.all([Promise.all(sets), overlayFlush])
  if (hasFrozen && overlaysOk && api.flush) {
    await api.flush({ unsavedTexts: true })
  }
  return (
    overlaysOk &&
    !snapshots.some((_, index) => required[index] && results[index]?.status === 'skipped')
  )
}
