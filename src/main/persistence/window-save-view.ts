// COMPAT(layout-owner): strips layout fields from window saves; remove after the window-owned path is deleted.
// Main owns layout: a window save's layout fields are dropped, and its view record is written into main's own records.
// Paired-server partitions pass through.

import {
  LOCAL_EXECUTION_HOST_ID,
  normalizeExecutionHostId,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../shared/execution-host/execution-host'
import type {
  WorkspaceSessionPatch,
  WorkspaceSessionState
} from '../../shared/workspace-session/workspace-session-state-types'
import {
  isLayoutSessionField,
  withoutLayoutSessionFields
} from '../../shared/workspace-layout/persistence/workspace-layout-beside'
import { loadWorkspaceLayoutWithoutReport } from '../../shared/workspace-layout/persistence/workspace-layout-load'
import { recordLayoutFallback } from '../../shared/workspace-layout/layout-fallback-counters'
import { nameBasedLoadContext } from '../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import type { WorkspaceLayoutModel } from '../../shared/workspace-layout/workspace-layout-model'
import {
  patchStoredSession,
  type TouchedSessionRecords
} from '../../shared/workspace-layout/persistence/workspace-layout-record-patch'
import { saveWorkspaceLayout } from '../../shared/workspace-layout/persistence/workspace-layout-save'
import type { ShutdownReconnectFacts } from '../runtime/terminal/recovery/shutdown-reconnect-facts'
import {
  presentViewRecordMaps,
  unkeptViewRecordEntries,
  windowViewRecordFromLoaded,
  windowViewRecordOf,
  withWindowViewRecord,
  type WindowViewRecord
} from '../../shared/workspace-layout/persistence/window-view-record'
import { mergeKeptViewRecords, narrowLoadedViewRecord } from './window-save-view-post-load'
import { patchSlicedSession } from './terminal-topology/pane-admission/pane-admission-change'
import {
  loadTiedSlice,
  tieWorkspaces
} from '../../shared/workspace-layout/persistence/workspace-layout-load-ties'
import { workspaceMembership } from '../../shared/workspace-layout/persistence/workspace-layout-load-slice'
import { isMainLayoutCacheOracleEnabled } from '../runtime/terminal/surface/layout-cache-oracle-gate'
import {
  shouldCheckSlicedSession,
  verifySlicedWindowViewMerge
} from './terminal-topology/pane-admission/sliced-command-load-oracle'

export const isLayoutField = isLayoutSessionField

/** Visited empty workspaces retain owner rows so recorded closes survive relaunch. */
function withVisitedRowOwners(
  layout: WorkspaceLayoutModel,
  visited: Readonly<Record<string, number>> | undefined
): WorkspaceLayoutModel {
  if (!visited) {
    return layout
  }
  const added = Object.keys(layout.workspaces).filter(
    (key) => Object.hasOwn(visited, key) && !layout.legacy.terminalRowOwners[key]
  )
  if (added.length === 0) {
    return layout
  }
  const owners = { ...layout.legacy.terminalRowOwners }
  for (const key of added) {
    owners[key] = true
  }
  return { ...layout, legacy: { ...layout.legacy, terminalRowOwners: owners } }
}

/** Workspaces in `stored` that `visited` would add to `terminalRowOwners` (absent from `tabsByWorktree`). */
function missingVisitedRowOwners(
  stored: WorkspaceSessionState,
  visited: Readonly<Record<string, number>> | undefined
): string[] {
  if (!visited) {
    return []
  }
  const missing: string[] = []
  for (const key of Object.keys(visited)) {
    if (
      !Object.hasOwn(stored.tabsByWorktree ?? {}, key) &&
      workspaceMembership(stored, key) !== 0
    ) {
      missing.push(key)
    }
  }
  return missing
}

/** The stored partition with the record's view and facts written into main's own records (a slice when one is exact). */
function storedWithViewRecord(
  partition: ExecutionHostId,
  stored: WorkspaceSessionState,
  save: WorkspaceSessionPatch,
  record: WindowViewRecord,
  touched?: TouchedSessionRecords,
  computeKept = false
): { session: WorkspaceSessionState; kept?: WindowViewRecord } {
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
  const tied = tieWorkspaces([stored], effectiveRecord.workspaces, [], { adaptiveCap: true })
  const slice = tied ? loadTiedSlice(partition, stored, tied, context) : null
  if (!slice) {
    recordLayoutFallback('window_view_save.whole_partition_load')
  }
  const loaded = slice?.loaded ?? loadWorkspaceLayoutWithoutReport(partition, stored, context)
  let session: WorkspaceSessionState = stored
  let kept: WindowViewRecord | undefined
  let narrowedUsed = false

  if (!slice && presentMaps.length > 0) {
    const keptMaps = computeKept ? presentMaps : []
    const narrowed = narrowLoadedViewRecord(
      loaded,
      effectiveRecord,
      saved.lastVisitedAtByWorktreeId,
      keptMaps
    )
    if (narrowed && narrowed.changedWorkspaces.length === 0) {
      session = stored
      kept = computeKept
        ? windowViewRecordFromLoaded(loaded, effectiveRecord.workspaces, presentMaps)
        : undefined
      narrowedUsed = true
    } else if (narrowed) {
      const subTied = tieWorkspaces([stored], narrowed.changedWorkspaces, [], { adaptiveCap: true })
      const subSlice = subTied ? loadTiedSlice(partition, stored, subTied, context) : null
      if (subSlice) {
        const subJoined = saveWorkspaceLayout({
          ...withWindowViewRecord(subSlice.loaded, narrowed.subRecord, subSlice.slice),
          layout: withVisitedRowOwners(subSlice.loaded.layout, saved.lastVisitedAtByWorktreeId)
        })
        const subBefore = saveWorkspaceLayout(subSlice.loaded)
        session = patchSlicedSession(stored, subBefore, subJoined, touched)
        if (computeKept) {
          const baseKept = windowViewRecordFromLoaded(
            loaded,
            narrowed.unchangedWorkspaces,
            presentMaps
          )
          const subKept = windowViewRecordOf(
            partition,
            subJoined,
            narrowed.changedWorkspaces,
            null,
            { skipSlice: true, maps: presentMaps }
          )
          kept = mergeKeptViewRecords(effectiveRecord.workspaces, baseKept, subKept, presentMaps)
        }
        narrowedUsed = true
      }
    }
  }

  if (!narrowedUsed) {
    // On a slice, keep the slice's narrow view fields so patching only diffs layout records (callers drop non-layout fields).
    const joined = saveWorkspaceLayout({
      ...withWindowViewRecord(loaded, effectiveRecord, slice ? slice.slice : saved),
      layout: withVisitedRowOwners(loaded.layout, saved.lastVisitedAtByWorktreeId)
    })
    const before = saveWorkspaceLayout(loaded)
    session = slice
      ? patchSlicedSession(stored, before, joined, touched)
      : patchStoredSession(stored, before, joined, touched)
    kept =
      computeKept && presentMaps.length > 0
        ? windowViewRecordOf(partition, joined, effectiveRecord.workspaces, null, {
            skipSlice: true,
            maps: presentMaps
          })
        : undefined
  }

  if (
    (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') &&
    (slice || narrowedUsed) &&
    isMainLayoutCacheOracleEnabled() &&
    shouldCheckSlicedSession(stored)
  ) {
    const fullLoaded = loadWorkspaceLayoutWithoutReport(partition, stored, context)
    const fullJoined = saveWorkspaceLayout({
      ...withWindowViewRecord(fullLoaded, record, saved),
      layout: withVisitedRowOwners(fullLoaded.layout, saved.lastVisitedAtByWorktreeId)
    })
    const fullTouched: TouchedSessionRecords | undefined = touched ? new Map() : undefined
    const fullSession = patchStoredSession(
      stored,
      saveWorkspaceLayout(fullLoaded),
      fullJoined,
      fullTouched
    )
    verifySlicedWindowViewMerge(
      `host=${partition} workspaces=[${record.workspaces.join(',')}]`,
      { session, touched },
      { session: fullSession, touched: fullTouched }
    )
  }
  return { session, kept }
}

function withMainLayoutFields<T extends WorkspaceSessionPatch>(
  save: T,
  joined: WorkspaceSessionState,
  fields: Iterable<string>
): T {
  const mains: Readonly<Record<string, unknown>> = joined
  const result: Record<string, unknown> = { ...save }
  for (const field of fields) {
    if (isLayoutField(field)) {
      result[field] = mains[field]
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every field is the save's own or main's stored session's, the same session type.
  return result as T
}

/** A full window save (session:set, shutdown staging) with main's layout and the window's view record written into it. */
export function windowViewSaveForMain(
  stored: WorkspaceSessionState,
  save: WorkspaceSessionState,
  hostId: string | null | undefined,
  record: WindowViewRecord | undefined,
  reconnectFacts?: ReconnectFactsFor
): WorkspaceSessionState {
  const partition = normalizeExecutionHostId(hostId) ?? LOCAL_EXECUTION_HOST_ID
  if (parseExecutionHostId(partition)?.kind === 'runtime') {
    return save
  }
  const own = withoutLayoutSessionFields(save)
  const written = record ? storedWithViewRecord(partition, stored, own, record).session : stored
  const result = withMainLayoutFields(own, written, Object.keys(written))
  // Recompute reconnect evidence in main rather than trusting renderer snapshots.
  return reconnectFacts
    ? withReconnectFacts(result, reconnectFacts(result, partition), RECONNECT_FACT_FIELDS)
    : result
}

export type ReconnectFactsFor = (
  session: WorkspaceSessionState,
  partition: ExecutionHostId
) => ShutdownReconnectFacts

const RECONNECT_FACT_FIELDS = [
  'activeWorktreeIdsOnShutdown',
  'remoteSessionIdsByTabId',
  'activeConnectionIdsAtShutdown'
] as const satisfies readonly (keyof ShutdownReconnectFacts)[]

function withReconnectFacts<T extends WorkspaceSessionPatch>(
  session: T,
  facts: ShutdownReconnectFacts,
  fields: readonly (keyof ShutdownReconnectFacts)[]
): T {
  const next: T = { ...session }
  for (const field of fields) {
    if (facts[field] === undefined) {
      delete next[field]
    } else {
      Object.assign(next, { [field]: facts[field] })
    }
  }
  return next
}

/**
 * A window patch with the layout records its view record changed. `touched`: per stored field, the keys the
 * write changed (layout fields only); null where the window's layout passes through (a paired server's partition).
 */
export function windowViewPatchForMain(
  stored: WorkspaceSessionState,
  patch: WorkspaceSessionPatch,
  hostId: string | null | undefined,
  record: WindowViewRecord | undefined,
  reconnectFacts?: ReconnectFactsFor
): {
  patch: WorkspaceSessionPatch
  touched: TouchedSessionRecords | null
  /** Saved fields and keys whose sent facts main did not keep: the window sends them again. */
  unkept?: Record<string, string[]>
} {
  const partition = normalizeExecutionHostId(hostId) ?? LOCAL_EXECUTION_HOST_ID
  if (parseExecutionHostId(partition)?.kind === 'runtime') {
    return { patch, touched: null }
  }
  const own = withoutLayoutSessionFields(patch)
  const touched: TouchedSessionRecords = new Map()
  const written = record?.workspaces.length
    ? storedWithViewRecord(partition, stored, own, record, touched, true)
    : null
  const result = written ? withMainLayoutFields(own, written.session, touched.keys()) : own
  const unkept = written?.kept && record ? unkeptViewRecordEntries(record, written.kept) : undefined
  // Replace only reconnect fields actually present in the patch.
  const carried = RECONNECT_FACT_FIELDS.filter((field) => Object.hasOwn(patch, field))
  return {
    patch:
      reconnectFacts && carried.length > 0
        ? withReconnectFacts(result, reconnectFacts({ ...stored, ...result }, partition), carried)
        : result,
    touched,
    ...(unkept && Object.keys(unkept).length > 0 ? { unkept } : {})
  }
}
