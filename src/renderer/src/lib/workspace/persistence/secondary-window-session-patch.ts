import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { isSecondaryAppWindow } from '../ownership/window-ownership-identity'
import {
  getRepoExecutionHostId,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { PersonWorkspaceKey } from '../../../../../shared/workspace/identity/person-workspace-key'
import type { WorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import type { WorkspaceSessionEntriesPatch } from '../../../../../shared/workspace-session/workspace-session-entries-patch'
import type { WorkspaceSessionPatch } from '../../../../../shared/workspace-session/workspace-session-state-types'
import type { HostPersistenceState } from './workspace-session-host-entries-write'
import { savedWorkspaceKey } from './workspace-session-view-routing'
import { GLOBAL_KEYED_SESSION_FIELDS } from './workspace-session-keyed-scopes'

/** Layout fields main ignores on main-owned partitions and WindowViewRecord never reads. */
const NON_VIEW_LAYOUT_FIELDS: ReadonlySet<string> = new Set([
  'tabGroupLayouts',
  'defaultTerminalTabsAppliedByWorktreeId',
  'sleepingAgentSessionsByPaneKey',
  'clientHostedBrowserPagesByWorktree'
])

function hasAnyRuntimePartition(state: HostPersistenceState): boolean {
  if ((state.hydratedRuntimeSessionHostIds?.length ?? 0) > 0) {
    return true
  }
  for (const repo of state.repos) {
    if (parseExecutionHostId(getRepoExecutionHostId(repo))?.kind === 'runtime') {
      return true
    }
  }
  for (const owner of [...(selectFolderWorkspaces(state) ?? []), ...(state.projectGroups ?? [])]) {
    if (parseExecutionHostId(owner.executionHostId)?.kind === 'runtime') {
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
      !hasAnyRuntimePartition(state) &&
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

/** Window-scoped selection fields forwarded by main's fence to `windowOwnership.updateWindowView`. */
const SECONDARY_SELECTION_FIELDS: ReadonlySet<string> = new Set([
  'activeRepoId',
  'activeWorkspaceKey',
  'activeWorkspaceExecutionHostId',
  'activeWorktreeId'
])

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

/** Strip window-scoped selection fields from non-local slices on secondary windows; `local` carries them once. */
export function withoutSecondarySelectionFields(
  slice: WorkspaceSessionPatch
): WorkspaceSessionPatch {
  if (!isSecondaryAppWindow()) {
    return slice
  }
  const keys = Object.keys(slice)
  if (!keys.some((key) => SECONDARY_SELECTION_FIELDS.has(key))) {
    return slice
  }
  const kept: WorkspaceSessionPatch = {}
  const source: Readonly<Record<string, unknown>> = slice
  for (const key of keys) {
    if (!SECONDARY_SELECTION_FIELDS.has(key)) {
      Reflect.set(kept, key, source[key])
    }
  }
  return kept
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
