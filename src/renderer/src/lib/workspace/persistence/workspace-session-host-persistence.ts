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
  afterDesktopRelayProbe,
  probeDesktopRelays,
  desktopRelayWriteFor,
  replaceDesktopRelays
} from './desktop-relay-writes'
import {
  planAcknowledgedHostPatch,
  setSnapshotsWithRelays,
  settleSessionWrites,
  type SessionWriteOutcome,
  type SnapshotSetApi
} from './desktop-relay-write-plan'
import type { DesktopRelayWrite } from '../../../../../shared/workspace-session/desktop-relay-write'
import {
  routingTeammateViews,
  withTeammateViewGlobalsRouted,
  withoutTeammateViewSlices
} from './workspace-session-view-routing'
import type { WindowViewRecord } from '../../../../../shared/workspace-layout/persistence/window-view-record'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import { recordLayoutFallback } from '../../../../../shared/workspace-layout/layout-fallback-counters'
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

export function buildHostSessionRouting(
  state: HostPersistenceState,
  debounced = false
): HostSessionRouting {
  return ORCA_LAYOUT_OWNER_IS_MAIN || debounced
    ? memoizedHostSessionRouting(state, buildHostSessionRoutingFresh)
    : buildHostSessionRoutingFresh(state)
}

export function buildHostIdByWorktreeId(state: HostPersistenceState): HostIdByWorktreeId {
  return buildHostSessionRouting(state).hostIdByWorktreeId
}

/** Partition a session for writing: route each entry to its owner host, then restore the parked
 *  rows of every host that lost a contested id so this write cannot erase them. */
/** The host slices a debounced patch writes: a partial patch split fieldwise, minus partitions this window doesn't own. */
export function splitWorkspaceSessionPatchForWrite(
  patch: WorkspaceSessionPatch,
  state: HostPersistenceState,
  routing: HostSessionRouting
): HostSessionSlices {
  return withoutUnownedSecondaryPartitions(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: 'patch' mode splits a partial patch fieldwise.
    splitWorkspaceSessionForWrite(patch as WorkspaceSessionState, state, 'patch', routing)
  )
}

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
  // The contested shadow restores only worktree-keyed rows, so a host holding parked rows keeps today's rule.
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
  const patch = ORCA_LAYOUT_OWNER_IS_MAIN
    ? withoutSecondaryDiscardedPatchFields(rawPatch)
    : rawPatch
  if (
    ORCA_LAYOUT_OWNER_IS_MAIN &&
    isNoopMainOwnedWholePatch(patch, state, Boolean(acknowledged && api.patchEntries))
  ) {
    return { localWrite: Promise.resolve(), written: Promise.resolve(undefined) }
  }
  const afterProbe = afterDesktopRelayProbe(api, patch, () =>
    patchWorkspaceSessionByHost(api, patch, state, acknowledged, inputs)
  )
  if (afterProbe) {
    return afterProbe
  }
  const routing = buildHostSessionRouting(state, Boolean(acknowledged && api.patchEntries))
  recordLayoutFallback('renderer_save.whole_host_split')
  const slices = splitWorkspaceSessionPatchForWrite(patch, state, routing)
  const rawRouted = routedSessionHostIds(state, slices)
  const routed = ORCA_LAYOUT_OWNER_IS_MAIN
    ? new Set([...rawRouted].filter((hostId) => !isSkippedMainOwnedPartition(hostId)))
    : rawRouted
  acknowledged?.retainHosts(routed)
  if (ORCA_LAYOUT_OWNER_IS_MAIN) {
    settleWindowLayoutCopies(patch, slices, routed)
  }
  const { relayPlan, settleAcknowledgement } = planAcknowledgedHostPatch(
    api,
    slices,
    desktopRelayWriteFor(api, patch, slices, state),
    acknowledged,
    routing,
    inputs,
    patch
  )
  const local = (slices[LOCAL_EXECUTION_HOST_ID] ?? patch) as WorkspaceSessionPatch
  const carriedLocal = relayPlan?.carried.get(LOCAL_EXECUTION_HOST_ID)
  const localSlice = patchHostSlice(
    api,
    local,
    LOCAL_EXECUTION_HOST_ID,
    acknowledged,
    carriedLocal,
    ORCA_LAYOUT_OWNER_IS_MAIN
      ? (diffPatch) => completeSecondarySelectionFields(diffPatch, state)
      : undefined
  )
  const localWrite = localSlice.then(() => {})
  const hostWrites = nonLocalHostSessionEntries(slices).map(([hostId, slice]) =>
    patchHostSlice(
      api,
      ORCA_LAYOUT_OWNER_IS_MAIN ? withoutNonLocalMainOwnedGlobals(slice) : slice,
      hostId,
      acknowledged,
      relayPlan?.carried.get(hostId)
    ).catch((err: unknown) => {
      console.warn(`[session] host partition patch failed for ${hostId}:`, err)
      throw err
    })
  )
  // After the partition patches, so main applies relay ids to the rows they just wrote.
  const separate = relayPlan?.sendRest()
  const written = settleSessionWrites([localSlice, ...hostWrites, separate], relayPlan)
  settleAcknowledgement?.(written)
  // Why: a host failure must not surface as an unhandled rejection on the upload chain's promise.
  localWrite.catch(() => {})
  return { localWrite, written }
}

/** Write full snapshots to each owner and force main to disk; request/reply lifecycle receipts represent durability, unlike debounced UI updates. */
export async function persistWorkspaceSessionByHost(
  api: DurableSessionApi,
  payload: WorkspaceSessionState,
  state: HostPersistenceState
): Promise<void> {
  const separate = await probeDesktopRelays(api)
  const { snapshots, desktopRelays } = buildWorkspaceSessionHostSnapshots(payload, state, separate)
  await setSnapshotsWithRelays(api, snapshots, desktopRelays)
  await api.flush()
}

/** Build local-first full-session snapshots for the beforeunload / quit paths. With
 *  `relaysSeparate`, the relay ids leave them for one write main applies by ownership. */
export function buildWorkspaceSessionHostSnapshots(
  payload: WorkspaceSessionState,
  state: HostPersistenceState,
  relaysSeparate = false
): { snapshots: WorkspaceSessionHostSnapshot[]; desktopRelays: DesktopRelayWrite | null } {
  recordLayoutFallback('renderer_save.whole_snapshot_persist')
  // Why 'replace': quit snapshots are applied as full partition sets.
  const slices = withoutUnownedSecondaryPartitions(
    splitWorkspaceSessionForWrite(payload, state, 'replace')
  )
  const desktopRelays = relaysSeparate ? replaceDesktopRelays(slices, state) : null
  // They replace main's copy, including when the unload is vetoed and the window stays.
  windowAcknowledgedSessionEntries.forget()
  const snapshots: WorkspaceSessionHostSnapshot[] = [
    { state: slices[LOCAL_EXECUTION_HOST_ID] ?? payload },
    ...nonLocalHostSessionEntries(slices).map(([hostId, hostState]) => ({
      state: ORCA_LAYOUT_OWNER_IS_MAIN
        ? withoutNonLocalMainOwnedSnapshotGlobals(hostState)
        : hostState,
      hostId
    }))
  ]
  return {
    desktopRelays,
    snapshots: ORCA_LAYOUT_OWNER_IS_MAIN ? snapshots.map(withMainOwnedView) : snapshots
  }
}
