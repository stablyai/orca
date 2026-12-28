import {
  buildHostSessionRoutingFresh,
  memoizedHostSessionRouting
} from './host-session-routing-memo'
import type { SessionRelevantField } from './workspace-session'
import type {
  WorkspaceSessionPatch,
  WorkspaceSessionState
} from '../../../../../shared/workspace-session/workspace-session-state-types'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import {
  attachHostSessionShadow,
  type HostSessionWriteMode,
  type WorktreeHostClaims
} from './workspace-session-host-contention'
import {
  nonLocalHostSessionEntries,
  splitWorkspaceSessionByHost,
  type HostSessionSlices,
  type HostIdByWorktreeId
} from './workspace-session-host-split'
import {
  buildWorktreeIdByTabId,
  extendWorktreeIdByTabId
} from '../../../../../shared/workspace-session/workspace-session-host-records'
import {
  windowAcknowledgedSessionEntries,
  type AcknowledgedWorkspaceSessionEntries
} from './workspace-session-acknowledged-entries'
import {
  patchHostSlice,
  routedSessionHostIds,
  type SessionApi,
  type HostPersistenceState
} from './workspace-session-host-entries-write'
import {
  planAcknowledgedHostPatch,
  setSnapshots,
  settleSessionWrites,
  type SessionWriteOutcome,
  type SnapshotSetApi
} from './desktop-relay-write-plan'
import {
  routingTeammateViews,
  withTeammateViewGlobalsRouted,
  withoutTeammateViewSlices
} from './workspace-session-view-routing'
import type { WindowViewRecord } from '../../../../../shared/workspace-layout/persistence/window-view-record'
import { settleWindowLayoutCopies, withMainOwnedView } from './main-owned-session-saves'
import {
  completeSecondarySelectionFields,
  isNoopMainOwnedWholePatch,
  isSkippedMainOwnedPartition,
  withoutNonLocalMainOwnedGlobals,
  withoutNonLocalMainOwnedSnapshotGlobals,
  withoutSecondaryDiscardedPatchFields,
  withoutUnownedSecondaryPartitions
} from './secondary-window-session-patch'

import { dropWslMovedFolderChats } from '@/store/repos/wsl-moved-folder-chats'

export type { SessionApi, HostPersistenceState }

type DurableSessionApi = SessionApi & SnapshotSetApi & { flush: () => Promise<void> }

export type WorkspaceSessionHostSnapshot = {
  state: WorkspaceSessionState
  hostId?: ExecutionHostId
  /** Main-owned layouts: the window's view record of the partition; `state` then carries no layout fields. */
  view?: WindowViewRecord
}

export type HostSessionRouting = {
  hostIdByWorktreeId: HostIdByWorktreeId
  claims: WorktreeHostClaims
}

export function buildHostSessionRouting(state: HostPersistenceState): HostSessionRouting {
  return memoizedHostSessionRouting(state, buildHostSessionRoutingFresh)
}

export function buildHostIdByWorktreeId(state: HostPersistenceState): HostIdByWorktreeId {
  return buildHostSessionRouting(state).hostIdByWorktreeId
}

/** Partition a session for writing: route each entry to its owner host, then restore the parked
 *  rows of every host that lost a contested id so this write cannot erase them. */
export function splitWorkspaceSessionForWrite(
  windowPayload: WorkspaceSessionState,
  state: HostPersistenceState,
  mode: HostSessionWriteMode,
  routing = buildHostSessionRouting(state),
  splitByHost: typeof splitWorkspaceSessionByHost = splitWorkspaceSessionByHost
): HostSessionSlices {
  const catalogRuntimeHostIds = new Set(state.repos.map((repo) => getRepoExecutionHostId(repo)))
  // A patch replaces fields fieldwise, so a host whose last entry went needs the emptied field. Only a
  // partition this window loaded and still catalogs is one its state speaks for in full.
  // The contested shadow restores only worktree-keyed and tab-keyed rows, so a host holding parked rows keeps today's rule.
  const emptyContainerHostIds =
    mode === 'patch'
      ? (state.hydratedRuntimeSessionHostIds ?? []).filter(
          (hostId) =>
            catalogRuntimeHostIds.has(hostId) && !state.contestedHostWorkspaceSessions?.[hostId]
        )
      : []
  // Use live tab catalogs for layouts-only patches; payload-only routing loses remote park scrollback in local pruning (#21295).
  const worktreeIdByTabId = extendWorktreeIdByTabId(buildWorktreeIdByTabId(windowPayload), state)
  const payload = withTeammateViewGlobalsRouted(windowPayload, state, worktreeIdByTabId)
  const hostIdByWorktreeId = routingTeammateViews(routing.hostIdByWorktreeId)
  const slices = splitByHost(payload, hostIdByWorktreeId, {
    worktreeIdByTabId,
    emptyContainerHostIds
  })
  if (state.wslMovedProjects?.length) {
    for (const [, slice] of nonLocalHostSessionEntries(slices)) {
      dropWslMovedFolderChats(slice, state.wslMovedProjects)
    }
  }
  attachHostSessionShadow(slices, state.contestedHostWorkspaceSessions, routing.claims, mode)
  return withoutTeammateViewSlices(slices)
}

export function patchWorkspaceSessionByHost(
  api: SessionApi,
  rawPatch: WorkspaceSessionPatch,
  state: HostPersistenceState,
  acknowledged?: AcknowledgedWorkspaceSessionEntries,
  inputs: readonly SessionRelevantField[] = []
): { localWrite: Promise<void>; written: Promise<SessionWriteOutcome | void> } {
  const patch = withoutSecondaryDiscardedPatchFields(rawPatch)
  if (isNoopMainOwnedWholePatch(patch, state, Boolean(acknowledged && api.patchEntries))) {
    return { localWrite: Promise.resolve(), written: Promise.resolve(undefined) }
  }
  const routing = buildHostSessionRouting(state)
  const slices = withoutUnownedSecondaryPartitions(
    splitWorkspaceSessionForWrite(patch as WorkspaceSessionState, state, 'patch', routing)
  )
  const rawRouted = routedSessionHostIds(state, slices)
  const routed = new Set([...rawRouted].filter((hostId) => !isSkippedMainOwnedPartition(hostId)))
  acknowledged?.retainHosts(routed)

  settleWindowLayoutCopies(patch, slices, routed)

  const { settleAcknowledgement } = planAcknowledgedHostPatch(
    api,
    slices,
    acknowledged,
    routing,
    inputs,
    patch
  )
  const local = (slices[LOCAL_EXECUTION_HOST_ID] ?? patch) as WorkspaceSessionPatch
  let isSkipped = false
  const onSkipped = (): void => {
    isSkipped = true
  }
  const localSlice = patchHostSlice(
    api,
    local,
    LOCAL_EXECUTION_HOST_ID,
    acknowledged,
    onSkipped,
    (diffPatch) => completeSecondarySelectionFields(diffPatch, state)
  )
  const localWrite = localSlice.then(() => {})
  const hostWrites = nonLocalHostSessionEntries(slices).map(([hostId, slice]) =>
    patchHostSlice(
      api,
      withoutNonLocalMainOwnedGlobals(slice),
      hostId,
      acknowledged,
      onSkipped
    ).catch((err: unknown) => {
      console.warn(`[session] host partition patch failed for ${hostId}:`, err)
      throw err
    })
  )
  const written = settleSessionWrites([localSlice, ...hostWrites]).then(() =>
    isSkipped ? { isSkipped } : undefined
  )
  settleAcknowledgement?.(written)
  // Why: a host failure must not surface as an unhandled rejection on the upload chain's promise.
  localWrite.catch(() => {})
  return { localWrite, written }
}

/** Write full snapshots to each owner and force main to disk; request/reply lifecycle receipts represent durability, unlike debounced UI updates. False when main refused this computer's. */
export async function persistWorkspaceSessionByHost(
  api: DurableSessionApi,
  payload: WorkspaceSessionState,
  state: HostPersistenceState
): Promise<boolean> {
  const { snapshots } = buildWorkspaceSessionHostSnapshots(payload, state)
  const stored = await setSnapshots(api, snapshots)
  await api.flush()
  return stored
}

/** Build local-first full-session snapshots for the beforeunload / quit paths. */
export function buildWorkspaceSessionHostSnapshots(
  payload: WorkspaceSessionState,
  state: HostPersistenceState
): { snapshots: WorkspaceSessionHostSnapshot[] } {
  // Why 'replace': quit snapshots are applied as full partition sets.
  const slices = withoutUnownedSecondaryPartitions(
    splitWorkspaceSessionForWrite(payload, state, 'replace')
  )
  // They replace main's copy, including when the unload is vetoed and the window stays.
  windowAcknowledgedSessionEntries.forget()
  const snapshots: WorkspaceSessionHostSnapshot[] = [
    { state: slices[LOCAL_EXECUTION_HOST_ID] ?? payload },
    ...nonLocalHostSessionEntries(slices).map(([hostId, hostState]) => ({
      state: withoutNonLocalMainOwnedSnapshotGlobals(hostState),
      hostId
    }))
  ]
  return {
    snapshots: snapshots.map(withMainOwnedView)
  }
}
