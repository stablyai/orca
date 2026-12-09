import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import {
  currentWindowKey,
  getWindowOwnershipSnapshot,
  hasWindowOwnershipSnapshotHydrated,
  isSecondaryAppWindow
} from '../ownership/window-ownership-client'
import { claimsForWindowKey } from '../ownership/window-ownership-snapshot-queries'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { WindowOwnershipSnapshot } from '../../../../../shared/window-ownership/window-claims'
import type { PersonWorkspaceKey } from '../../../../../shared/workspace/identity/person-workspace-key'
import type { WorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import { isPureClientPartitionFrozenHost } from '../../../runtime/web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import type { WorkspaceSessionEntriesPatch } from '../../../../../shared/workspace-session/workspace-session-entries-patch'
import type {
  WorkspaceSessionPatch,
  WorkspaceSessionState
} from '../../../../../shared/workspace-session/workspace-session-state-types'
import type { HostPersistenceState } from './workspace-session-host-entries-write'
import type { HostSessionSlices } from './workspace-session-host-split'
import { savedWorkspaceKey } from './workspace-session-view-routing'
import {
  ACTIVE_GLOBAL_TAB_KEYED_FIELD,
  ACTIVE_REPO_KEYED_FIELD,
  ACTIVE_WORKTREE_KEYED_FIELD,
  GLOBAL_KEYED_SESSION_FIELDS
} from './workspace-session-keyed-scopes'

/** Layout fields main ignores on main-owned partitions and WindowViewRecord never reads. */
const NON_VIEW_LAYOUT_FIELDS: ReadonlySet<string> = new Set([
  'tabGroupLayouts',
  'defaultTerminalTabsAppliedByWorktreeId',
  'sleepingAgentSessionsByPaneKey',
  'clientHostedBrowserPagesByWorktree'
])

let cachedOwnedSnapshot: WindowOwnershipSnapshot | null = null
let cachedOwnedWindowKey = ''
let cachedOwnedHydrated = false
let cachedOwnedHosts: ReadonlySet<ExecutionHostId> | null = null

function hostIdOfWorkspaceIdentity(identity: string): ExecutionHostId | null {
  const sep = identity.indexOf('|')
  return sep > 0 ? normalizeExecutionHostId(identity.slice(0, sep)) : null
}

function ownedHostsForSecondaryWindow(
  windowKey: string,
  snapshot: WindowOwnershipSnapshot,
  hydrated: boolean
): ReadonlySet<ExecutionHostId> | null {
  if (
    snapshot === cachedOwnedSnapshot &&
    windowKey === cachedOwnedWindowKey &&
    hydrated === cachedOwnedHydrated
  ) {
    return cachedOwnedHosts
  }
  const hosts = new Set<ExecutionHostId>()
  for (const claim of claimsForWindowKey(windowKey, snapshot)) {
    hosts.add(claim.hostId)
  }
  for (const [identity, ownerKey] of Object.entries(snapshot.ownerByWorkspace)) {
    if (ownerKey === windowKey) {
      const hostId = hostIdOfWorkspaceIdentity(identity)
      if (hostId) {
        hosts.add(hostId)
      }
    }
  }
  for (const [identity, entries] of Object.entries(snapshot.splitByWorkspace ?? {})) {
    if (entries.some((entry) => entry.windowKey === windowKey)) {
      const hostId = hostIdOfWorkspaceIdentity(identity)
      if (hostId) {
        hosts.add(hostId)
      }
    }
  }
  // Fail open only before ownership hydration (or in tests with an empty unhydrated snapshot); once hydrated, an empty secondary window owns no non-local partition.
  const hasKnownOwnership =
    hydrated ||
    snapshot.claims.length > 0 ||
    Object.keys(snapshot.ownerByWorkspace).length > 0 ||
    Object.keys(snapshot.splitByWorkspace ?? {}).length > 0
  const resolved =
    hosts.size > 0 || hasKnownOwnership
      ? new Set<ExecutionHostId>([LOCAL_EXECUTION_HOST_ID, ...hosts])
      : null
  cachedOwnedSnapshot = snapshot
  cachedOwnedWindowKey = windowKey
  cachedOwnedHydrated = hydrated
  cachedOwnedHosts = resolved
  return resolved
}

/** True when this window may write `hostId`. Secondary windows skip non-local partitions they own nothing on. */
export function secondaryWindowOwnsPartition(hostId: ExecutionHostId): boolean {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN || !isSecondaryAppWindow() || hostId === LOCAL_EXECUTION_HOST_ID) {
    return true
  }
  const owned = ownedHostsForSecondaryWindow(
    currentWindowKey(),
    getWindowOwnershipSnapshot(),
    hasWindowOwnershipSnapshotHydrated()
  )
  return owned === null || owned.has(hostId)
}

/** True when a main-owned build skips saving `hostId` (unowned secondary partition or frozen pure-client paired host). */
export function isSkippedMainOwnedPartition(hostId: ExecutionHostId): boolean {
  return (
    ORCA_LAYOUT_OWNER_IS_MAIN &&
    (!secondaryWindowOwnsPartition(hostId) || isPureClientPartitionFrozenHost(hostId))
  )
}

/** Strip non-local slices that this window must not write (unowned secondary partitions and frozen pure-client paired hosts). */
export function withoutUnownedSecondaryPartitions(slices: HostSessionSlices): HostSessionSlices {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return slices
  }
  let droppedAny = false
  const kept: HostSessionSlices = {}
  for (const [key, slice] of Object.entries(slices)) {
    const hostId = normalizeExecutionHostId(key)
    if (hostId && hostId !== LOCAL_EXECUTION_HOST_ID && isSkippedMainOwnedPartition(hostId)) {
      droppedAny = true
      continue
    }
    Reflect.set(kept, key, slice)
  }
  return droppedAny ? kept : slices
}

function hasAnyOwnedRuntimePartition(state: HostPersistenceState): boolean {
  for (const hostId of state.hydratedRuntimeSessionHostIds ?? []) {
    if (!isSkippedMainOwnedPartition(hostId)) {
      return true
    }
  }
  for (const repo of state.repos) {
    const hostId = getRepoExecutionHostId(repo)
    if (parseExecutionHostId(hostId)?.kind === 'runtime' && !isSkippedMainOwnedPartition(hostId)) {
      return true
    }
  }
  for (const owner of [...(selectFolderWorkspaces(state) ?? []), ...(state.projectGroups ?? [])]) {
    const parsed = parseExecutionHostId(owner.executionHostId)
    if (parsed?.kind === 'runtime' && !isSkippedMainOwnedPartition(parsed.id)) {
      return true
    }
  }
  return false
}

/** True when a main-owned whole patch cannot produce any IPC on any partition (skip split altogether). */
export function isNoopMainOwnedWholePatch(
  patch: WorkspaceSessionPatch,
  state: HostPersistenceState,
  usesEntriesApi: boolean
): boolean {
  const keys = Object.keys(patch)
  return (
    keys.length === 0 ||
    (usesEntriesApi &&
      !hasAnyOwnedRuntimePartition(state) &&
      keys.every((key) => NON_VIEW_LAYOUT_FIELDS.has(key)))
  )
}

/** Fields main's secondary-window fence unconditionally discards on debounced patches. */
const SEAM_SECONDARY_DISCARDED_PATCH_FIELDS = [
  'activeTabId',
  'activeConnectionIdsAtShutdown',
  'remoteSessionIdsByTabId',
  'desktopRelayOwnerByTabId',
  'desktopRelayAdoptionVersion',
  'sleepingAgentSessionsByPaneKey',
  'terminalPtyIncarnationsByPaneKey',
  'terminalTopologyRevisionByRepoId',
  'terminalSurfaceTombstonesByPaneKey',
  'closedTerminalTabTombstonesByTabId',
  'closedTerminalPanesByPaneKey'
] as const

const SECONDARY_DISCARDED_PATCH_FIELDS: ReadonlySet<string> = new Set(
  SEAM_SECONDARY_DISCARDED_PATCH_FIELDS
)

export type SecondarySelectionState = {
  activeWorkspaceKey?: WorkspaceKey | PersonWorkspaceKey | null
  activeWorktreeId?: string | null
  activeWorkspaceExecutionHostId?: ExecutionHostId | null
}

/** Drop fields main's secondary-window fence always discards before splitting or diffing. */
export function withoutSecondaryDiscardedPatchFields(
  patch: WorkspaceSessionPatch
): WorkspaceSessionPatch {
  if (!isSecondaryAppWindow()) {
    return patch
  }
  const keys = Object.keys(patch)
  if (!keys.some((key) => SECONDARY_DISCARDED_PATCH_FIELDS.has(key))) {
    return patch
  }
  const kept: WorkspaceSessionPatch = {}
  const source: Readonly<Record<string, unknown>> = patch
  for (const key of keys) {
    if (!SECONDARY_DISCARDED_PATCH_FIELDS.has(key)) {
      Reflect.set(kept, key, source[key])
    }
  }
  return kept
}

/** Strip redundant global focus/history/close-intent fields from non-local slices under main-owned layout (`local` carries them once and wins on merge). */
export function withoutNonLocalMainOwnedGlobals(
  slice: WorkspaceSessionPatch
): WorkspaceSessionPatch {
  const keys = Object.keys(slice)
  if (!keys.some((key) => GLOBAL_KEYED_SESSION_FIELDS.has(key))) {
    return slice
  }
  const kept: WorkspaceSessionPatch = {}
  const source: Readonly<Record<string, unknown>> = slice
  for (const key of keys) {
    if (!GLOBAL_KEYED_SESSION_FIELDS.has(key)) {
      Reflect.set(kept, key, source[key])
    }
  }
  return kept
}

/** Strip redundant global focus/history/close-intent fields from non-local quit snapshots under main-owned layout while keeping required nullable focus slots valid for schema reads. */
export function withoutNonLocalMainOwnedSnapshotGlobals(
  state: WorkspaceSessionState
): WorkspaceSessionState {
  const next: WorkspaceSessionState = { ...state }
  for (const field of GLOBAL_KEYED_SESSION_FIELDS) {
    if (
      field === ACTIVE_REPO_KEYED_FIELD ||
      field === ACTIVE_WORKTREE_KEYED_FIELD ||
      field === ACTIVE_GLOBAL_TAB_KEYED_FIELD
    ) {
      Reflect.set(next, field, null)
    } else {
      Reflect.deleteProperty(next, field)
    }
  }
  return next
}

/**
 * When a secondary window sends any workspace-selection field on `local`, include the full
 * `(activeWorkspaceKey, activeWorktreeId, activeWorkspaceExecutionHostId)` tuple so main's
 * `extractWindowSelectionUpdate` keeps the real host id instead of defaulting to `local`.
 */
export function completeSecondarySelectionFields(
  patch: WorkspaceSessionEntriesPatch,
  state: SecondarySelectionState
): void {
  if (!isSecondaryAppWindow()) {
    return
  }
  const fields = patch.fields
  const hasWorkspaceSelection =
    Object.hasOwn(fields, 'activeWorkspaceKey') ||
    Object.hasOwn(fields, 'activeWorktreeId') ||
    Object.hasOwn(fields, 'activeWorkspaceExecutionHostId')
  if (!hasWorkspaceSelection) {
    return
  }
  if (!Object.hasOwn(fields, 'activeWorkspaceKey') && state.activeWorkspaceKey !== undefined) {
    fields.activeWorkspaceKey = savedWorkspaceKey(state.activeWorkspaceKey)
  }
  if (!Object.hasOwn(fields, 'activeWorktreeId') && state.activeWorktreeId !== undefined) {
    fields.activeWorktreeId = state.activeWorktreeId
  }
  if (
    !Object.hasOwn(fields, 'activeWorkspaceExecutionHostId') &&
    state.activeWorkspaceExecutionHostId !== undefined
  ) {
    fields.activeWorkspaceExecutionHostId = state.activeWorkspaceExecutionHostId ?? null
  }
}
