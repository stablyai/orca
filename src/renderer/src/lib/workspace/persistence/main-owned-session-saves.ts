// On the main-owned layout path a window's saves carry no layout fields: main owns those records. What the window
// still owns (selection, focus, drafts, the facts it reports) goes as a view record of the workspaces whose records changed.

import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '../../../../../shared/orca-profiles/constants'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import { recordLayoutFallback } from '../../../../../shared/workspace-layout/layout-fallback-counters'
import {
  isLayoutSessionField,
  withoutLayoutSessionFields
} from '../../../../../shared/workspace-layout/persistence/workspace-layout-beside'
import {
  windowViewRecordOf,
  type WindowViewRecord
} from '../../../../../shared/workspace-layout/persistence/window-view-record'
import type { WorkspaceSessionEntriesPatch } from '../../../../../shared/workspace-session/workspace-session-entries-patch'
import type {
  WorkspaceSessionPatch,
  WorkspaceSessionState
} from '../../../../../shared/workspace-session/workspace-session-state-types'
import { PartitionSaveIndex } from './partition-save-index'
import { buildWindowViewRecordFromCopy } from './window-view-record-from-copy'
import {
  buildKeyedLayoutSlice,
  hasWindowViewRecordMaps,
  isUnchangedWindowView,
  verifyWindowViewRecordOracle
} from './main-owned-session-view-dedup'

/** Whether this partition's saves go without layout fields: main-owned layouts, except a paired server's partition. */
export function mainOwnsLayoutOf(hostId: ExecutionHostId | undefined): boolean {
  // COMPAT(paired-legacy-mirror): older servers without layout.remoteClient.v1 still write layout fields to runtime:*.
  return ORCA_LAYOUT_OWNER_IS_MAIN && parseExecutionHostId(hostId ?? null)?.kind !== 'runtime'
}

/**
 * Per partition, the window's own last-built value of each layout field. Saves send only changed fields, so the view
 * record is read from this copy: the first save after a mount builds every field.
 */
const windowLayoutCopies = new Map<ExecutionHostId, WorkspaceSessionPatch>()
const partitionSaveIndices = new Map<ExecutionHostId, PartitionSaveIndex>()
// Hosts whose last save failed/skipped (needs whole view) or whose copy lost an emptied field (needs one view).
const unsettledViewHosts = new Set<ExecutionHostId>()
const emptiedViewHosts = new Set<ExecutionHostId>()

export function hasWindowLayoutCopy(hostId: ExecutionHostId): boolean {
  return windowLayoutCopies.has(hostId)
}

export function markWindowLayoutCopyUnsettled(hostId: ExecutionHostId): void {
  if (ORCA_LAYOUT_OWNER_IS_MAIN) {
    unsettledViewHosts.add(hostId)
  }
}

export function clearWindowLayoutCopyUnsettled(hostId: ExecutionHostId, isWholeView = true): void {
  emptiedViewHosts.delete(hostId)
  if (isWholeView) {
    unsettledViewHosts.delete(hostId)
  }
}

function partitionIndexFor(hostId: ExecutionHostId): PartitionSaveIndex {
  let index = partitionSaveIndices.get(hostId)
  if (!index) {
    index = new PartitionSaveIndex()
    partitionSaveIndices.set(hostId, index)
  }
  return index
}

/** A remount starts from whole fields again. */
export function forgetWindowLayoutCopies(): void {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return
  }
  windowLayoutCopies.clear()
  partitionSaveIndices.clear()
  unsettledViewHosts.clear()
  emptiedViewHosts.clear()
}

/**
 * Before a patch's slices are saved: a layout field the patch carries that a partition's slice lacks has no entry
 * for that partition any more (its last tab, file or page went), so its copy drops the field. `hostIds`: the
 * partitions this window still writes; the others' copies go.
 */
export function settleWindowLayoutCopies(
  patch: WorkspaceSessionPatch,
  slices: Readonly<Record<string, WorkspaceSessionPatch | undefined>>,
  hostIds: ReadonlySet<ExecutionHostId>
): void {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return
  }
  const fields = Object.keys(patch).filter((field) => isLayoutSessionField(field))
  for (const [hostId, copy] of windowLayoutCopies) {
    if (!hostIds.has(hostId)) {
      windowLayoutCopies.delete(hostId)
      partitionSaveIndices.delete(hostId)
      unsettledViewHosts.delete(hostId)
      emptiedViewHosts.delete(hostId)
      continue
    }
    const slice = slices[hostId]
    const emptied = fields.filter(
      (field) => Object.hasOwn(copy, field) && !(slice && Object.hasOwn(slice, field))
    )
    if (emptied.length > 0) {
      windowLayoutCopies.set(
        hostId,
        Object.fromEntries(Object.entries(copy).filter(([field]) => !emptied.includes(field)))
      )
      partitionSaveIndices.get(hostId)?.markDirty()
      emptiedViewHosts.add(hostId)
    }
  }
}

/**
 * The window's copy of the partition with this save's layout fields; the save's own fields win. `whole`: the save is
 * the whole partition (session:set, shutdown staging), so it replaces the copy: a field it lacks is empty now.
 */
function windowCopyWith(
  hostId: ExecutionHostId,
  slice: WorkspaceSessionPatch,
  whole = false
): {
  previous: WorkspaceSessionPatch | undefined
  copy: WorkspaceSessionPatch
  window: WorkspaceSessionState
} {
  const layout = Object.fromEntries(
    Object.entries(slice).filter(([field]) => isLayoutSessionField(field))
  )
  const previous = windowLayoutCopies.get(hostId)
  const copy = whole ? layout : { ...previous, ...layout }
  windowLayoutCopies.set(hostId, copy)
  return { previous, copy, window: { ...getDefaultWorkspaceSession(), ...copy, ...slice } }
}

/** A full snapshot (session:set, shutdown staging) without layout fields, with every workspace's view. */
export function withMainOwnedView<
  T extends { state: WorkspaceSessionState; hostId?: ExecutionHostId }
>(snapshot: T): T & { view?: WindowViewRecord } {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return snapshot
  }
  if (!mainOwnsLayoutOf(snapshot.hostId)) {
    return snapshot
  }
  const hostId = snapshot.hostId ?? LOCAL_EXECUTION_HOST_ID
  partitionSaveIndices.get(hostId)?.markDirty()
  unsettledViewHosts.delete(hostId)
  emptiedViewHosts.delete(hostId)
  return {
    ...snapshot,
    state: withoutLayoutSessionFields(snapshot.state),
    view: windowViewRecordOf(hostId, windowCopyWith(hostId, snapshot.state, true).window, null)
  }
}

/** A whole-field patch without layout fields, with every workspace's view when it carried any. */
export function patchWithMainOwnedView(
  hostId: ExecutionHostId,
  slice: WorkspaceSessionPatch
): { patch: WorkspaceSessionPatch; view?: WindowViewRecord } {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return { patch: slice }
  }
  if (!mainOwnsLayoutOf(hostId)) {
    return { patch: slice }
  }
  const patch = withoutLayoutSessionFields(slice)
  const changed = new Set(Object.keys(slice))
  if (Object.keys(slice).some((field) => isLayoutSessionField(field))) {
    recordLayoutFallback('renderer_save.whole_field_view_build')
    partitionSaveIndices.get(hostId)?.markDirty()
    unsettledViewHosts.delete(hostId)
    const { window } = windowCopyWith(hostId, slice)
    return { patch, view: windowViewRecordOf(hostId, window, null, changed) }
  }
  // A visit alone still goes as a record, so main keeps the visited workspaces' owner rows.
  const visited = Object.keys(slice.lastVisitedAtByWorktreeId ?? {})
  return visited.length > 0 ? { patch, view: { workspaces: visited } } : { patch }
}

function withoutLayoutEntries(patch: WorkspaceSessionEntriesPatch): WorkspaceSessionEntriesPatch {
  const entries = Object.fromEntries(
    Object.entries(patch.entries).filter(([field]) => !isLayoutSessionField(field))
  )
  return { fields: withoutLayoutSessionFields(patch.fields), entries }
}

function buildMainOwnedEntriesResult(
  hostId: ExecutionHostId,
  previous: WorkspaceSessionPatch | undefined,
  slice: WorkspaceSessionPatch,
  copy: WorkspaceSessionPatch,
  windowState: WorkspaceSessionState,
  patch: WorkspaceSessionEntriesPatch,
  hasResentKeys: boolean
): { patch: WorkspaceSessionEntriesPatch; view?: WindowViewRecord; isWholeView?: boolean } {
  const index = partitionIndexFor(hostId)
  const stripped = withoutLayoutEntries(patch)
  const changed = new Set([...Object.keys(patch.fields), ...Object.keys(patch.entries)])
  const hasVisitChange = changed.has('lastVisitedAtByWorktreeId')
  const hasEmptiedCopy = emptiedViewHosts.has(hostId)
  const canComparePreviousView =
    previous !== undefined &&
    !hasResentKeys &&
    !unsettledViewHosts.has(hostId) &&
    !hasEmptiedCopy &&
    !hasVisitChange
  let previousView: WindowViewRecord | null = null
  const prevWindowState: WorkspaceSessionState | null = canComparePreviousView
    ? { ...getDefaultWorkspaceSession(), ...previous }
    : null
  // A removed row is listed only in the copy before this save.
  const workspaces = index.applyEntriesAndResolveWorkspaces(
    previous,
    slice,
    copy,
    patch,
    prevWindowState
      ? (prevWorkspaces, prevIndex) => {
          previousView = buildWindowViewRecordFromCopy(
            prevWindowState,
            prevWorkspaces,
            changed,
            prevIndex
          )
        }
      : undefined
  )
  let rawView: WindowViewRecord | undefined
  if (workspaces?.size !== 0) {
    if (workspaces === null) {
      recordLayoutFallback('renderer_save.view_record_whole_workspaces')
    }
    const fromCopy = buildWindowViewRecordFromCopy(windowState, workspaces, changed, index)
    if (fromCopy !== null) {
      rawView = fromCopy
    } else {
      recordLayoutFallback('renderer_save.view_record_loader_fallback')
      rawView = windowViewRecordOf(hostId, windowState, workspaces && [...workspaces], changed)
    }
  }
  verifyWindowViewRecordOracle(hostId, previous, windowState, patch, changed, rawView)
  if (!rawView || (!hasVisitChange && !hasWindowViewRecordMaps(rawView))) {
    if (hasEmptiedCopy) {
      emptiedViewHosts.delete(hostId)
    }
    return { patch: stripped }
  }
  if (isUnchangedWindowView(previousView, rawView, workspaces)) {
    return { patch: stripped }
  }
  return workspaces === null
    ? { patch: stripped, view: rawView, isWholeView: true }
    : { patch: stripped, view: rawView }
}

/** An entries patch without layout fields, with the view of the workspaces whose layout records changed. */
export function entriesWithMainOwnedView(
  hostId: ExecutionHostId,
  slice: WorkspaceSessionPatch,
  patch: WorkspaceSessionEntriesPatch,
  options?: { hasResentKeys?: boolean }
): { patch: WorkspaceSessionEntriesPatch; view?: WindowViewRecord; isWholeView?: boolean } {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return { patch }
  }
  if (!mainOwnsLayoutOf(hostId)) {
    return { patch }
  }
  const { previous, copy, window: windowState } = windowCopyWith(hostId, slice)
  return buildMainOwnedEntriesResult(
    hostId,
    previous,
    slice,
    copy,
    windowState,
    patch,
    options?.hasResentKeys === true
  )
}

/**
 * Keyed entries fast path for main-owned partitions: merges only the changed layout keys into the
 * window copy and builds the narrow WindowViewRecord without full-fleet slicing. Returns `null`
 * if this partition has no baseline copy yet (caller falls back to the whole path).
 */
export function keyedEntriesWithMainOwnedView(
  hostId: ExecutionHostId,
  patch: WorkspaceSessionEntriesPatch,
  options?: { hasResentKeys?: boolean }
): { patch: WorkspaceSessionEntriesPatch; view?: WindowViewRecord } | null {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN || !mainOwnsLayoutOf(hostId)) {
    return { patch }
  }
  const previous = windowLayoutCopies.get(hostId)
  if (!previous) {
    return null
  }
  const layoutSlice = buildKeyedLayoutSlice(previous, patch)
  const hasVisitChange =
    Object.hasOwn(patch.fields, 'lastVisitedAtByWorktreeId') ||
    Object.hasOwn(patch.entries, 'lastVisitedAtByWorktreeId')
  if (!layoutSlice && !hasVisitChange) {
    return { patch: withoutLayoutEntries(patch) }
  }
  const copy: WorkspaceSessionPatch = layoutSlice ? { ...previous, ...layoutSlice } : previous
  if (layoutSlice) {
    windowLayoutCopies.set(hostId, copy)
  }
  const windowState: WorkspaceSessionState = { ...getDefaultWorkspaceSession(), ...copy }
  return buildMainOwnedEntriesResult(
    hostId,
    previous,
    layoutSlice ?? {},
    copy,
    windowState,
    patch,
    options?.hasResentKeys === true
  )
}
