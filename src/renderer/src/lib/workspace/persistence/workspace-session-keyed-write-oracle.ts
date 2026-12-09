import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId,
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
import {
  currentWindowKey,
  getWindowOwnershipSnapshot,
  hasWindowOwnershipSnapshotHydrated,
  isSecondaryAppWindow
} from '../ownership/window-ownership-client'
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
import {
  nonLocalHostSessionEntries,
  splitWorkspaceSessionByHostForOracle
} from './workspace-session-host-split'
import {
  completeSecondarySelectionFields,
  withoutNonLocalMainOwnedGlobals,
  withoutSecondaryDiscardedPatchFields
} from './secondary-window-session-patch'
import { isPureClientPartitionFrozenHost } from '../../../runtime/web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'

type OracleSnapshotCandidate = {
  readonly openFiles?: unknown
  readonly editorDrafts?: unknown
  readonly browserPagesByWorkspace?: unknown
  readonly unifiedTabsByWorktree?: unknown
}

function isWorkspaceSessionSnapshot(
  state: HostPersistenceState
): state is HostPersistenceState & WorkspaceSessionSnapshot {
  const candidate: OracleSnapshotCandidate = state
  return (
    candidate.openFiles !== undefined &&
    candidate.editorDrafts !== undefined &&
    candidate.browserPagesByWorkspace !== undefined &&
    candidate.unifiedTabsByWorktree !== undefined
  )
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isEmptyPlainRecord(value: unknown): boolean {
  return isPlainRecord(value) && Object.keys(value).length === 0
}

/**
 * Keyed-path skip parity check against the renderer's ownership snapshot (does not reuse production predicates).
 * Guards against keyed-write coding slips; main's session fencer is the authoritative backstop for stale
 * snapshots as well as whole-patch and quit-snapshot skips (see `satellite-partition-skip-oracle.test.ts`).
 */
function independentSecondaryMaySkipHost(hostId: ExecutionHostId): boolean {
  if (!isSecondaryAppWindow() || hostId === LOCAL_EXECUTION_HOST_ID) {
    return false
  }
  const winKey = currentWindowKey()
  const snapshot = getWindowOwnershipSnapshot()
  const hasSnapshotState =
    hasWindowOwnershipSnapshotHydrated() ||
    snapshot.claims.length > 0 ||
    Object.keys(snapshot.ownerByWorkspace).length > 0 ||
    Object.keys(snapshot.splitByWorkspace ?? {}).length > 0
  if (!hasSnapshotState) {
    return false
  }
  const windowRecord = snapshot.claims.find((entry) => entry.windowKey === winKey)
  if (windowRecord?.claims.some((claim) => claim.hostId === hostId)) {
    return false
  }
  for (const [identity, ownerKey] of Object.entries(snapshot.ownerByWorkspace)) {
    const sep = identity.indexOf('|')
    if (
      ownerKey === winKey &&
      sep > 0 &&
      normalizeExecutionHostId(identity.slice(0, sep)) === hostId
    ) {
      return false
    }
  }
  for (const [identity, entries] of Object.entries(snapshot.splitByWorkspace ?? {})) {
    const sep = identity.indexOf('|')
    if (
      sep > 0 &&
      normalizeExecutionHostId(identity.slice(0, sep)) === hostId &&
      entries.some((entry) => entry.windowKey === winKey)
    ) {
      return false
    }
  }
  return true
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
    routing,
    splitWorkspaceSessionByHostForOracle
  )
  const actualByHost: Record<string, WorkspaceSessionEntriesPatch> = {}
  for (const [hostId, diff] of keyedDiffs) {
    if (!isEmptyEntriesPatch(diff.patch)) {
      actualByHost[hostId] = diff.patch
    }
  }
  const expectedByHost: Record<string, WorkspaceSessionEntriesPatch> = {}
  const localSlice: WorkspaceSessionPatch = slices[LOCAL_EXECUTION_HOST_ID] ?? patch
  const localDiff = acknowledged.diff(LOCAL_EXECUTION_HOST_ID, localSlice)
  if (ORCA_LAYOUT_OWNER_IS_MAIN) {
    completeSecondarySelectionFields(localDiff.patch, state)
    // Switch-on keyed writes skip untouched `local`; drop only empty `{}` containers that host-split seeded from a non-empty remote-only field when local had nothing acknowledged.
    if (!Object.hasOwn(actualByHost, LOCAL_EXECUTION_HOST_ID)) {
      const patchRecord: Readonly<Record<string, unknown>> = patch
      for (const [field, value] of Object.entries(localDiff.patch.fields)) {
        const rawValue = patchRecord[field]
        const prevLocal = acknowledged.acknowledgedField(LOCAL_EXECUTION_HOST_ID, field)
        if (
          isEmptyPlainRecord(value) &&
          isPlainRecord(rawValue) &&
          Object.keys(rawValue).length > 0 &&
          (prevLocal === undefined || isEmptyPlainRecord(prevLocal))
        ) {
          Reflect.deleteProperty(localDiff.patch.fields, field)
        }
      }
    }
  }
  if (!isEmptyEntriesPatch(localDiff.patch)) {
    expectedByHost[LOCAL_EXECUTION_HOST_ID] = localDiff.patch
  }
  for (const [hostId, slice] of nonLocalHostSessionEntries(slices)) {
    const adjusted = ORCA_LAYOUT_OWNER_IS_MAIN ? withoutNonLocalMainOwnedGlobals(slice) : slice
    const hostDiff = acknowledged.diff(hostId, adjusted)
    if (isEmptyEntriesPatch(hostDiff.patch)) {
      continue
    }
    if (
      ORCA_LAYOUT_OWNER_IS_MAIN &&
      !Object.hasOwn(actualByHost, hostId) &&
      (independentSecondaryMaySkipHost(hostId) || isPureClientPartitionFrozenHost(hostId))
    ) {
      continue
    }
    expectedByHost[hostId] = hostDiff.patch
  }
  const diffs = diffJsonValues('keyedSessionWrite', actualByHost, expectedByHost)
  if (diffs.length > 0) {
    failRendererLayoutCacheOracle(
      'renderer-keyed-session-write-parity',
      `fields=${fields.join(',')}`,
      diffs
    )
  }
}
