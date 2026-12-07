import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import type {
  WorkspaceSessionPatch,
  WorkspaceSessionState
} from '../../../../../shared/workspace-session/workspace-session-state-types'
import type {
  WorkspaceSessionEntriesPatch,
  WorkspaceSessionEntriesPatchResult
} from '../../../../../shared/workspace-session/workspace-session-entries-patch'
import type { DesktopRelayWrite } from '../../../../../shared/workspace-session/desktop-relay-write'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type {
  AcknowledgedWorkspaceSessionEntries,
  WorkspaceSessionEntriesDiff
} from './workspace-session-acknowledged-entries'
import type { HostSessionSlices } from './workspace-session-host-split'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { WorkspaceTabOwnerCatalog } from '../../../../../shared/workspace-session/workspace-session-host-records'
import type { WorkspaceRuntimeOwnerProjection } from '../ownership/workspace-runtime-host-ownership'
import type { DesktopRelayApi } from './desktop-relay-writes'
import type { WindowViewRecord } from '../../../../../shared/workspace-layout/persistence/window-view-record'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import {
  clearWindowLayoutCopyUnsettled,
  entriesWithMainOwnedView,
  markWindowLayoutCopyUnsettled,
  patchWithMainOwnedView
} from './main-owned-session-saves'
import type { TeammateViewFocusState } from './workspace-session-view-routing'
import type { PersonWorkspaceKey } from '../../../../../shared/workspace/identity/person-workspace-key'
import type { WorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'

export type HostPersistenceState = WorkspaceTabOwnerCatalog & {
  repos: readonly Pick<Repo, 'id' | 'connectionId' | 'executionHostId'>[]
  projectGroups?: readonly { id: string; executionHostId?: string | null }[]
  folderWorkspaces?: readonly {
    id: string
    projectGroupId: string
    executionHostId?: ExecutionHostId | null
  }[]
  worktreesByRepo: Record<string, readonly WorkspaceRuntimeOwnerProjection[]>
  restoredRuntimeHostIdByWorkspaceSessionKey?: Record<string, ExecutionHostId>
  hydratedRuntimeSessionHostIds?: readonly ExecutionHostId[]
  /** Entries a co-claimant host lost to the primary of a contested workspace id; written straight
   *  back to their own partition so the primary's write cannot erase them. */
  contestedHostWorkspaceSessions?: HostSessionSlices
  /** Partition each restored session key was read from. Routing honours it so a write returns rows
   *  to their own partition instead of re-deriving an owner the read never agreed to. */
  contestedPrimaryHostBySessionKey?: Record<string, ExecutionHostId>
  activeWorkspaceKey?: WorkspaceKey | PersonWorkspaceKey | null
} & TeammateViewFocusState

export type SessionApi = DesktopRelayApi & {
  get: (hostId?: ExecutionHostId) => Promise<WorkspaceSessionState>
  patch: (
    args: WorkspaceSessionPatch,
    hostId?: ExecutionHostId,
    view?: WindowViewRecord
  ) => Promise<void>
  /** Absent on clients whose session store takes whole fields only (the paired web client). */
  patchEntries?: (
    args: WorkspaceSessionEntriesPatch,
    hostId?: ExecutionHostId,
    relays?: DesktopRelayWrite['hosts'][number],
    view?: WindowViewRecord
  ) => Promise<WorkspaceSessionEntriesPatchResult>
}

/** Hosts this window can still write: its catalogs' owners, hydrated partitions and this write's. */
export function routedSessionHostIds(
  state: Pick<
    HostPersistenceState,
    'repos' | 'hydratedRuntimeSessionHostIds' | 'folderWorkspaces' | 'projectGroups'
  >,
  slices: HostSessionSlices
): Set<ExecutionHostId> {
  const hostIds = new Set<ExecutionHostId>([LOCAL_EXECUTION_HOST_ID])
  for (const key of Object.keys(slices)) {
    const hostId = normalizeExecutionHostId(key)
    if (hostId) {
      hostIds.add(hostId)
    }
  }
  for (const repo of state.repos) {
    hostIds.add(getRepoExecutionHostId(repo))
  }
  for (const hostId of state.hydratedRuntimeSessionHostIds ?? []) {
    hostIds.add(hostId)
  }
  for (const owner of [...(selectFolderWorkspaces(state) ?? []), ...(state.projectGroups ?? [])]) {
    const parsed = parseExecutionHostId(owner.executionHostId)
    if (parsed) {
      hostIds.add(parsed.id)
    }
  }
  return hostIds
}

/** How main took relay ids sent with a partition's entries; absent when none were sent. */
export type CarriedRelayStatus = {
  hostId: ExecutionHostId
  relays: NonNullable<WorkspaceSessionEntriesPatchResult['relays']> | 'skipped'
}

/** How main took the relay ids a partition write carried; nothing when it carried none. */
export function carriedRelayAnswer(
  hostId: ExecutionHostId,
  relays: DesktopRelayWrite['hosts'][number] | undefined,
  result: { status: string; relays?: CarriedRelayStatus['relays'] } | void
): CarriedRelayStatus | void {
  if (!relays) {
    return undefined
  }
  return {
    hostId,
    relays: result?.status === 'skipped' ? 'skipped' : (result?.relays ?? 'unchanged')
  }
}

export function isEmptyEntriesPatch(patch: WorkspaceSessionEntriesPatch): boolean {
  return Object.keys(patch.fields).length === 0 && Object.keys(patch.entries).length === 0
}

/** One partition's write: only the entries main hasn't acknowledged when it supports that, else
 *  the whole fields. A failed or fenced write forgets main's copy so the next one goes whole.
 *  `relays` (entries writes only): this partition's relay ids, applied in the same write. */
export function patchHostSlice(
  api: SessionApi,
  slice: WorkspaceSessionPatch,
  hostId: ExecutionHostId,
  acknowledged: AcknowledgedWorkspaceSessionEntries | undefined,
  relays?: DesktopRelayWrite['hosts'][number],
  prepareDiffPatch?: (patch: WorkspaceSessionEntriesPatch) => void
): Promise<CarriedRelayStatus | void> {
  if (!acknowledged || !api.patchEntries) {
    const target = hostId === LOCAL_EXECUTION_HOST_ID ? undefined : hostId
    if (ORCA_LAYOUT_OWNER_IS_MAIN) {
      const whole = patchWithMainOwnedView(hostId, slice)
      return api.patch(whole.patch, target, whole.view)
    }
    return api.patch(slice, target)
  }
  const diff = acknowledged.diff(hostId, slice)
  if (ORCA_LAYOUT_OWNER_IS_MAIN) {
    prepareDiffPatch?.(diff.patch)
    if (isEmptyEntriesPatch(diff.patch) && !relays) {
      diff.acknowledge()
      return Promise.resolve(undefined)
    }
    const { patch, view, isWholeView } = entriesWithMainOwnedView(hostId, slice, diff.patch, {
      hasResentKeys: diff.hasResentKeys
    })
    if (isEmptyEntriesPatch(patch) && !relays && !view) {
      diff.acknowledge()
      return Promise.resolve(undefined)
    }
    return sendHostEntries(
      api.patchEntries,
      { ...diff, patch },
      hostId,
      acknowledged,
      relays,
      view,
      undefined,
      isWholeView
    )
  }
  return sendHostEntries(api.patchEntries, diff, hostId, acknowledged, relays, undefined)
}

/** Send one partition's entries diff and record main's answer: acknowledged when it took them,
 *  forgotten (whole next time) when it skipped, failed or stored something else. */
export function sendHostEntries(
  patchEntries: NonNullable<SessionApi['patchEntries']>,
  { patch, acknowledge }: WorkspaceSessionEntriesDiff,
  hostId: ExecutionHostId,
  acknowledged: AcknowledgedWorkspaceSessionEntries,
  relays?: DesktopRelayWrite['hosts'][number],
  view?: WindowViewRecord,
  onSkipped?: () => void,
  isWholeView = false
): Promise<CarriedRelayStatus | void> {
  if (ORCA_LAYOUT_OWNER_IS_MAIN && isEmptyEntriesPatch(patch) && !relays && !view) {
    acknowledge()
    return Promise.resolve(undefined)
  }
  const target = hostId === LOCAL_EXECUTION_HOST_ID ? undefined : hostId
  // Switch-off still sends empty saves so main's noteWindowSessionSaveUnchanged sees them; switch-on re-lists evicted pages directly on eviction.
  return (
    ORCA_LAYOUT_OWNER_IS_MAIN
      ? patchEntries(patch, target, relays, view)
      : patchEntries(patch, target, relays)
  ).then(
    (result): CarriedRelayStatus | void => {
      if (result.status === 'skipped') {
        acknowledged.forget(hostId)
        if (ORCA_LAYOUT_OWNER_IS_MAIN) {
          markWindowLayoutCopyUnsettled(hostId)
        }
        onSkipped?.()
      } else {
        acknowledge()
        if (ORCA_LAYOUT_OWNER_IS_MAIN) {
          clearWindowLayoutCopyUnsettled(hostId, isWholeView)
        }
      }
      if (result.normalizedFields?.length) {
        acknowledged.forget(hostId, result.normalizedFields)
      }
      if (result.normalizedEntries) {
        acknowledged.forgetEntries(hostId, result.normalizedEntries)
      }
      return carriedRelayAnswer(hostId, relays, result)
    },
    (error: unknown) => {
      acknowledged.forget(hostId)
      if (ORCA_LAYOUT_OWNER_IS_MAIN) {
        markWindowLayoutCopyUnsettled(hostId)
      }
      throw error
    }
  )
}
