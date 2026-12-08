import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import {
  diffJsonValues,
  MAX_LAYOUT_CACHE_ORACLE_WORKSPACES
} from '../../../../../shared/workspace-layout/layout-cache-oracle-diff'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import type { WorkspaceSessionEntriesPatch } from '../../../../../shared/workspace-session/workspace-session-entries-patch'
import type {
  WorkspaceSessionPatch,
  WorkspaceSessionState
} from '../../../../../shared/workspace-session/workspace-session-state-types'
import {
  failRendererLayoutCacheOracle,
  isRendererLayoutCacheOracleEnabled
} from '../../../runtime/workspace-layout/testing/renderer-open-files-oracle-harness'
import { ownWorkspaceKeys } from '../ownership/own-workspace-entries'
import type { SessionRelevantField, WorkspaceSessionSnapshot } from './workspace-session'
import { buildWorkspaceSessionPatch } from './workspace-session-patch'
import type {
  AcknowledgedWorkspaceSessionEntries,
  WorkspaceSessionEntriesDiff
} from './workspace-session-acknowledged-entries'
import {
  isEmptyEntriesPatch,
  type HostPersistenceState
} from './workspace-session-host-entries-write'
import {
  splitWorkspaceSessionForWrite,
  type HostSessionRouting
} from './workspace-session-host-persistence'
import { nonLocalHostSessionEntries } from './workspace-session-host-split'
import {
  completeSecondarySelectionFields,
  withoutSecondaryDiscardedPatchFields,
  withoutSecondarySelectionFields
} from './secondary-window-session-patch'
import { GLOBAL_KEYED_SESSION_FIELDS } from './workspace-session-keyed-scopes'

function isWorkspaceSessionSnapshot(
  state: HostPersistenceState
): state is HostPersistenceState & WorkspaceSessionSnapshot {
  return (
    'openFiles' in state &&
    state.openFiles !== undefined &&
    'editorDrafts' in state &&
    state.editorDrafts !== undefined &&
    'browserPagesByWorkspace' in state &&
    state.browserPagesByWorkspace !== undefined &&
    'unifiedTabsByWorktree' in state &&
    state.unifiedTabsByWorktree !== undefined
  )
}

/** In test/e2e with the layout-cache oracle enabled, check the keyed per-host diffs match a fresh whole split. */
export function verifyKeyedSessionWriteOracle(
  state: HostPersistenceState,
  fields: readonly SessionRelevantField[],
  acknowledged: AcknowledgedWorkspaceSessionEntries,
  routing: HostSessionRouting,
  keyedDiffs: readonly [ExecutionHostId, WorkspaceSessionEntriesDiff][]
): void {
  if (
    (import.meta.env.MODE !== 'e2e' && import.meta.env.MODE !== 'test') ||
    !isRendererLayoutCacheOracleEnabled() ||
    !isWorkspaceSessionSnapshot(state) ||
    ownWorkspaceKeys(state.tabsByWorktree ?? {}).length > MAX_LAYOUT_CACHE_ORACLE_WORKSPACES
  ) {
    return
  }
  const rawPatch = buildWorkspaceSessionPatch(state, fields)
  const patch = ORCA_LAYOUT_OWNER_IS_MAIN
    ? withoutSecondaryDiscardedPatchFields(rawPatch)
    : rawPatch
  const slices = splitWorkspaceSessionForWrite(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: mirrors patchWorkspaceSessionByHost which passes a partial patch to splitWorkspaceSessionForWrite in 'patch' mode.
    patch as WorkspaceSessionState,
    state,
    'patch',
    routing
  )
  const expectedByHost: Record<string, WorkspaceSessionEntriesPatch> = {}
  const localSlice: WorkspaceSessionPatch = slices[LOCAL_EXECUTION_HOST_ID] ?? patch
  const localDiff = acknowledged.diff(LOCAL_EXECUTION_HOST_ID, localSlice)
  if (ORCA_LAYOUT_OWNER_IS_MAIN) {
    completeSecondarySelectionFields(localDiff.patch, state)
  }
  if (!isEmptyEntriesPatch(localDiff.patch)) {
    expectedByHost[LOCAL_EXECUTION_HOST_ID] = localDiff.patch
  }
  for (const [hostId, slice] of nonLocalHostSessionEntries(slices)) {
    const adjusted = ORCA_LAYOUT_OWNER_IS_MAIN ? withoutSecondarySelectionFields(slice) : slice
    const hostDiff = acknowledged.diff(hostId, adjusted)
    if (!isEmptyEntriesPatch(hostDiff.patch)) {
      expectedByHost[hostId] = hostDiff.patch
    }
  }
  const actualByHost: Record<string, WorkspaceSessionEntriesPatch> = {}
  for (const [hostId, diff] of keyedDiffs) {
    if (!isEmptyEntriesPatch(diff.patch)) {
      actualByHost[hostId] = diff.patch
    }
  }
  // Keyed writes intentionally skip non-local partitions that have zero changed entries (avoiding
  // redundant global selection broadcasts when another partition's map happened to share the flush).
  const comparableExpected: Record<string, WorkspaceSessionEntriesPatch> = {}
  for (const [hostId, expected] of Object.entries(expectedByHost)) {
    const skippedUnchangedRemote =
      hostId !== LOCAL_EXECUTION_HOST_ID &&
      !Object.hasOwn(actualByHost, hostId) &&
      Object.keys(expected.entries).length === 0 &&
      Object.keys(expected.fields).every((field) => GLOBAL_KEYED_SESSION_FIELDS.has(field))
    if (!skippedUnchangedRemote) {
      comparableExpected[hostId] = expected
    }
  }
  const diffs = diffJsonValues('keyedSessionWrite', actualByHost, comparableExpected)
  if (diffs.length > 0) {
    failRendererLayoutCacheOracle(
      'renderer-keyed-session-write-parity',
      `fields=${fields.join(',')}`,
      diffs
    )
  }
}
