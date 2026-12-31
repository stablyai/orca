// COMPAT(revert-save-format): strips layout fields from window saves so main remains the sole writer of persisted workspace layout; keep while the revert-compatible save format stays.
// Main owns layout: a window save's layout fields are dropped, and its view record is written into main's own records.
// Paired-server partitions pass through.

import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId,
  parseExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { WorkspaceSessionEntriesPatch } from '#shared/workspace-session/workspace-session-entries-patch'
import type {
  WorkspaceSessionPatch,
  WorkspaceSessionState
} from '#shared/workspace-session/workspace-session-state-types'
import {
  isLayoutSessionField,
  withoutLayoutSessionFields
} from '#shared/workspace-layout/persistence/workspace-layout-beside'
import { loadWorkspaceLayoutWithoutReport } from '#shared/workspace-layout/persistence/workspace-layout-load'
import { recordLayoutFallback } from '#shared/workspace-layout/layout-fallback-counters'
import { nameBasedLoadContext } from '#shared/workspace-layout/persistence/workspace-layout-minted-ids'
import {
  patchStoredSession,
  type TouchedSessionRecords
} from '#shared/workspace-layout/persistence/workspace-layout-record-patch'
import { saveWorkspaceLayout } from '#shared/workspace-layout/persistence/workspace-layout-save'
import {
  presentViewRecordMaps,
  unkeptViewRecordEntries,
  windowViewRecordOf,
  withWindowViewRecord,
  type WindowViewRecord
} from '#shared/workspace-layout/persistence/window-view-record'
import { patchSlicedSession } from './terminal-topology/pane-admission/pane-admission-change'
import {
  loadTiedSlice,
  MAX_ADAPTIVE_SLICED_WORKSPACES,
  tieWorkspaces
} from '#shared/workspace-layout/persistence/workspace-layout-load-ties'
import { MAX_SLICED_WORKSPACES } from '#shared/workspace-layout/persistence/workspace-layout-session-refs-cache'
import {
  hasAnyNewVisitedOwner,
  hasAnyViewMapEntries,
  missingVisitedRowOwners,
  narrowWindowViewRecordFromLoaded,
  withVisitedRowOwners
} from './window-save-view-narrow'
import {
  narrowWindowViewRecordForPatch,
  unkeptEntriesForNarrowedPatch
} from './window-save-view-patch-narrow'
import {
  peekSavedPartition,
  readSavedPartition,
  readSavedPartitionLayout,
  type SavedPartitionCacheOwner
} from '../runtime/terminal/surface/saved-partition-layout-cache'
import {
  canReuseCachedPartitionForViewPatch,
  mergeViewRecordWithCachedRead,
  withMainLayoutFields,
  type CachedViewPatchAdvance
} from './window-save-view-cached'
import {
  RECONNECT_FACT_FIELDS,
  runtimePassThroughPatch,
  runtimePassThroughSave,
  withPatchReconnectFacts,
  withReconnectFacts,
  type ReconnectFactsFor
} from './window-save-reconnect-facts'
import {
  verifyNarrowedViewPatchOracle,
  verifyNarrowedViewSaveOracle,
  verifySlicedViewRecordMergeOracle
} from './window-save-view-oracle-verify'

export const isLayoutField = isLayoutSessionField

type StoredViewSave = {
  partition: ExecutionHostId
  stored: WorkspaceSessionState
  save: WorkspaceSessionPatch
  record: WindowViewRecord
  touched?: TouchedSessionRecords
  computeKept?: boolean
  skipFallbackCounters?: boolean
}

/** The stored partition with the record's view and facts written into main's own records (a slice when one is exact). */
function storedWithViewRecord({
  partition,
  stored,
  save,
  record,
  touched,
  computeKept = false,
  skipFallbackCounters = false
}: StoredViewSave): { session: WorkspaceSessionState; kept?: WindowViewRecord } {
  const saved = { ...stored, ...save }
  const presentMaps = presentViewRecordMaps(record)
  // A visit-only record carries no view/fact maps; it can only add missing `terminalRowOwners`.
  let effectiveRecord = record
  if (presentMaps.length === 0) {
    const missingOwners = missingVisitedRowOwners(stored, saved.lastVisitedAtByWorktreeId)
    if (missingOwners.length === 0) {
      return { session: stored }
    }
    effectiveRecord = { workspaces: missingOwners }
  }
  const context = nameBasedLoadContext()
  const tied = tieWorkspaces([stored], effectiveRecord.workspaces, [], partition, {
    adaptiveCap: true
  })
  const slice = tied ? loadTiedSlice(partition, stored, tied, context) : null
  if (!slice && !skipFallbackCounters) {
    recordLayoutFallback('window_view_save.whole_partition_load')
  }
  const loaded = slice?.loaded ?? loadWorkspaceLayoutWithoutReport(partition, stored, context)
  // On a slice, keep the slice's narrow view fields so patching only diffs layout records (callers drop non-layout fields).
  const joined = saveWorkspaceLayout({
    ...withWindowViewRecord(loaded, effectiveRecord, slice ? slice.slice : saved),
    layout: withVisitedRowOwners(loaded.layout, saved.lastVisitedAtByWorktreeId)
  })
  const before = saveWorkspaceLayout(loaded)
  const session = slice
    ? patchSlicedSession(stored, before, joined, touched)
    : patchStoredSession(stored, before, joined, touched)
  const kept =
    computeKept && presentMaps.length > 0
      ? windowViewRecordOf(partition, joined, effectiveRecord.workspaces, null, {
          skipSlice: true,
          maps: presentMaps
        })
      : undefined
  if (slice) {
    verifySlicedViewRecordMergeOracle({
      partition,
      stored,
      saved,
      record,
      context,
      tiedSize: tied!.tied.size,
      actualSession: session,
      actualTouched: touched,
      withVisitedRowOwners
    })
  }
  return { session, kept }
}

/** A full window save (session:set, shutdown staging) with main's layout and the window's view record written into it. */
export function windowViewSaveForMain(
  stored: WorkspaceSessionState,
  save: WorkspaceSessionState,
  hostId: string | null | undefined,
  record: WindowViewRecord | undefined,
  reconnectFacts?: ReconnectFactsFor,
  cacheOwner?: SavedPartitionCacheOwner | null
): WorkspaceSessionState {
  return windowViewSaveForMainWithTouched({
    stored,
    save,
    hostId,
    record,
    reconnectFacts,
    cacheOwner
  }).session
}

type WindowViewSave = {
  stored: WorkspaceSessionState
  save: WorkspaceSessionState
  hostId: string | null | undefined
  record: WindowViewRecord | undefined
  reconnectFacts?: ReconnectFactsFor
  cacheOwner?: SavedPartitionCacheOwner | null
}

/**
 * Same as `windowViewSaveForMain`, plus `touched` (layout keys written, or `null` for pass-through
 * runtime partitions) so callers can derive the exact write scope via `windowWrittenWorkspacesForFullSave`.
 */
export function windowViewSaveForMainWithTouched({
  stored,
  save,
  hostId,
  record,
  reconnectFacts,
  cacheOwner
}: WindowViewSave): { session: WorkspaceSessionState; touched: TouchedSessionRecords | null } {
  const partition = normalizeExecutionHostId(hostId) ?? LOCAL_EXECUTION_HOST_ID
  if (parseExecutionHostId(partition)?.kind === 'runtime') {
    return runtimePassThroughSave(stored, save, partition, reconnectFacts)
  }
  const own = withoutLayoutSessionFields(save)
  const narrowed =
    record && record.workspaces.length > MAX_SLICED_WORKSPACES
      ? narrowWindowViewRecordFromLoaded(
          readSavedPartitionLayout(partition, stored, cacheOwner),
          stored,
          own,
          record
        )
      : record
  const savedVisited = Object.hasOwn(own, 'lastVisitedAtByWorktreeId')
    ? own.lastVisitedAtByWorktreeId
    : stored.lastVisitedAtByWorktreeId
  const emptyNoop =
    narrowed !== undefined &&
    narrowed.workspaces.length === 0 &&
    (narrowed !== record ||
      (!hasAnyViewMapEntries(narrowed) && !hasAnyNewVisitedOwner(stored, savedVisited)))
  const touched: TouchedSessionRecords = new Map()
  const merged =
    narrowed && !emptyNoop
      ? storedWithViewRecord({ partition, stored, save: own, record: narrowed, touched })
      : null
  const writtenSession = merged ? merged.session : stored
  if (record && narrowed && narrowed !== record) {
    verifyNarrowedViewSaveOracle({
      partition,
      record,
      narrowed,
      actualSession: writtenSession,
      actualTouched: touched,
      runFull: (fullTouched) =>
        storedWithViewRecord({
          partition,
          stored,
          save: own,
          record,
          touched: fullTouched,
          computeKept: false,
          skipFallbackCounters: true
        })
    })
  }
  const result = withMainLayoutFields(own, writtenSession, Object.keys(writtenSession))
  // Recompute reconnect evidence in main rather than trusting renderer snapshots.
  const session = reconnectFacts
    ? withReconnectFacts(result, reconnectFacts(result, partition), RECONNECT_FACT_FIELDS)
    : result
  return { session, touched }
}

export type { ReconnectFactsFor }

/**
 * A window patch with the layout records its view record changed. `touched`: per stored field, the keys the
 * write changed (layout fields only); null only when a pass-through runtime partition changed a whole-partition field.
 */
export function windowViewPatchForMain(
  stored: WorkspaceSessionState,
  patch: WorkspaceSessionPatch,
  hostId: string | null | undefined,
  record: WindowViewRecord | undefined,
  reconnectFacts?: ReconnectFactsFor,
  cacheOwner?: SavedPartitionCacheOwner | null,
  entries?: WorkspaceSessionEntriesPatch
): {
  patch: WorkspaceSessionPatch
  touched: TouchedSessionRecords | null
  /** Saved fields and keys whose sent facts main did not keep: the window sends them again. */
  unkept?: Record<string, string[]>
  /** Incremental saved-partition cache update when the patch reused the loaded partition. */
  partitionAdvance?: CachedViewPatchAdvance
} {
  const partition = normalizeExecutionHostId(hostId) ?? LOCAL_EXECUTION_HOST_ID
  if (parseExecutionHostId(partition)?.kind === 'runtime') {
    return runtimePassThroughPatch(stored, patch, partition, reconnectFacts, entries)
  }
  const own = withoutLayoutSessionFields(patch)
  // Narrow against the cached partition whenever warm; on a cold cache only force-load when the
  // record would exceed the adaptive slice cap (smaller slices stay cheaper than a cold whole load).
  // Visit-only records (no view/fact maps) skip narrowing and take the O(visited) fast path below.
  const estimatedPartitionSize = Math.max(
    Object.keys(stored.tabsByWorktree ?? {}).length,
    Object.keys(stored.unifiedTabs ?? {}).length,
    Object.keys(stored.tabGroups ?? {}).length
  )
  const adaptivePatchCap = Math.max(
    MAX_SLICED_WORKSPACES,
    Math.min(MAX_ADAPTIVE_SLICED_WORKSPACES, Math.floor(estimatedPartitionSize / 4))
  )
  const hasMaps = record ? presentViewRecordMaps(record).length > 0 : false
  const cachedLoad =
    record && record.workspaces.length > MAX_SLICED_WORKSPACES && hasMaps
      ? (peekSavedPartition(partition, stored, cacheOwner) ??
        (record.workspaces.length > adaptivePatchCap
          ? readSavedPartition(partition, stored, cacheOwner).load
          : null))
      : null
  const cachedForNarrow = cachedLoad?.loaded ?? null
  const narrowedInfo =
    record && cachedForNarrow
      ? narrowWindowViewRecordForPatch(cachedForNarrow, stored, own, record)
      : null
  const effectiveRecord = narrowedInfo ? narrowedInfo.record : record
  const touched: TouchedSessionRecords = new Map()
  const canReuseCachedPartition = canReuseCachedPartitionForViewPatch(
    stored,
    effectiveRecord,
    hasMaps,
    cachedLoad
  )
  let written: { session: WorkspaceSessionState; kept?: WindowViewRecord } | null = null
  let partitionAdvance: CachedViewPatchAdvance | undefined
  if (effectiveRecord?.workspaces.length) {
    if (canReuseCachedPartition) {
      const merged = mergeViewRecordWithCachedRead({
        stored,
        saved: { ...stored, ...own },
        own,
        record: effectiveRecord,
        cachedRead: cachedLoad.loaded,
        touched,
        computeKept: true
      })
      written = { session: merged.session, kept: merged.kept }
      partitionAdvance = merged.advance.canAdvanceCache ? merged.advance : undefined
    } else {
      written = storedWithViewRecord({
        partition,
        stored,
        save: own,
        record: effectiveRecord,
        touched,
        computeKept: true
      })
    }
  }
  const result = written ? withMainLayoutFields(own, written.session, touched.keys()) : own
  const unkept =
    narrowedInfo?.narrowed && record
      ? unkeptEntriesForNarrowedPatch(
          record,
          narrowedInfo.record,
          written?.kept,
          narrowedInfo.unkeptKeysByMap
        )
      : written?.kept && effectiveRecord
        ? unkeptViewRecordEntries(effectiveRecord, written.kept)
        : undefined
  if (record && (narrowedInfo?.narrowed || canReuseCachedPartition)) {
    verifyNarrowedViewPatchOracle({
      partition,
      record,
      narrowed: effectiveRecord!,
      actualSession: written ? written.session : stored,
      actualTouched: touched,
      actualUnkept: unkept,
      runFull: (fullTouched) =>
        storedWithViewRecord({
          partition,
          stored,
          save: own,
          record,
          touched: fullTouched,
          computeKept: true,
          skipFallbackCounters: true
        })
    })
  }
  return {
    patch: withPatchReconnectFacts(stored, patch, result, partition, reconnectFacts),
    touched,
    ...(unkept && Object.keys(unkept).length > 0 ? { unkept } : {}),
    ...(partitionAdvance ? { partitionAdvance } : {})
  }
}
