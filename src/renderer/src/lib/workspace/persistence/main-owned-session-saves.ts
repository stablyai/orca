// On the main-owned layout path a window's saves carry no layout fields: main owns those records. What the window
// still owns (selection, focus, drafts, the facts it reports) goes as a view record of the workspaces whose records changed.

import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '../../../../../shared/orca-profiles/constants'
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
import { buildWindowViewRecordFromCopy } from './window-view-record-from-copy'
import {
  buildKeyedLayoutSlice,
  changedVisitWorkspacesOf,
  filterInitialSeededWorkspaces,
  hasWindowViewRecordMaps,
  pruneUnchangedWindowView,
  verifyPrunedWindowViewOracle,
  verifyWindowViewRecordOracle
} from './main-owned-session-view-dedup'
import { withoutWaitingDraftWorkspaces } from './waiting-draft-view-workspaces'
import {
  clearWindowLayoutCopyUnsettled,
  emptiedViewHosts,
  forgetWindowLayoutCopies,
  hasWindowLayoutCopy,
  mainOwnsLayoutOf,
  markWindowLayoutCopyUnsettled,
  partitionIndexFor,
  partitionSaveIndices,
  seededInitialViewHosts,
  seedWindowLayoutCopy,
  settleWindowLayoutCopies,
  syncHostDrawnChatLabelsInWindowLayoutCopy,
  unsettledViewHosts,
  windowCopyWith,
  windowLayoutCopies
} from './window-layout-copy-state'

export {
  clearWindowLayoutCopyUnsettled,
  forgetWindowLayoutCopies,
  hasWindowLayoutCopy,
  mainOwnsLayoutOf,
  markWindowLayoutCopyUnsettled,
  seedWindowLayoutCopy,
  settleWindowLayoutCopies,
  syncHostDrawnChatLabelsInWindowLayoutCopy
}

/** A full snapshot (session:set, shutdown staging) without layout fields, with every workspace's view. */
export function withMainOwnedView<
  T extends { state: WorkspaceSessionState; hostId?: ExecutionHostId }
>(snapshot: T): T & { view?: WindowViewRecord } {
  if (!mainOwnsLayoutOf(snapshot.hostId)) {
    return snapshot
  }
  const hostId = snapshot.hostId ?? LOCAL_EXECUTION_HOST_ID
  partitionSaveIndices.get(hostId)?.markDirty()
  unsettledViewHosts.delete(hostId)
  emptiedViewHosts.delete(hostId)
  seededInitialViewHosts.delete(hostId)
  const { window } = windowCopyWith(hostId, snapshot.state, true)
  return {
    ...snapshot,
    state: withoutLayoutSessionFields(snapshot.state),
    view: withoutWaitingDraftWorkspaces(windowViewRecordOf(hostId, window, null), window)
  }
}

/** A whole-field patch without layout fields, with every workspace's view when it carried any. */
export function patchWithMainOwnedView(
  hostId: ExecutionHostId,
  slice: WorkspaceSessionPatch
): { patch: WorkspaceSessionPatch; view?: WindowViewRecord } {
  if (!mainOwnsLayoutOf(hostId)) {
    return { patch: slice }
  }
  const patch = withoutLayoutSessionFields(slice)
  const changed = new Set(Object.keys(slice))
  if (Object.keys(slice).some((field) => isLayoutSessionField(field))) {
    partitionSaveIndices.get(hostId)?.markDirty()
    unsettledViewHosts.delete(hostId)
    const { window } = windowCopyWith(hostId, slice)
    const view = windowViewRecordOf(hostId, window, null, changed)
    return { patch, view: withoutWaitingDraftWorkspaces(view, window) }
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
  const changedVisitWorkspaces = hasVisitChange
    ? changedVisitWorkspacesOf(patch)
    : new Set<string>()
  const hasEmptiedCopy = emptiedViewHosts.has(hostId)
  const isInitialSeeded = seededInitialViewHosts.has(hostId)
  const canComparePreviousView =
    previous !== undefined && !hasResentKeys && !unsettledViewHosts.has(hostId) && !hasEmptiedCopy
  let previousView: WindowViewRecord | null = null
  const prevWindowState: WorkspaceSessionState | null = canComparePreviousView
    ? { ...getDefaultWorkspaceSession(), ...previous }
    : null
  // A removed row is listed only in the copy before this save.
  const rawWorkspaces = index.applyEntriesAndResolveWorkspaces(
    previous,
    slice,
    copy,
    patch,
    prevWindowState
      ? (prevWorkspaces, prevIndex) => {
          const scopedPrev = isInitialSeeded
            ? filterInitialSeededWorkspaces(prevWorkspaces, windowState, changedVisitWorkspaces)
            : prevWorkspaces
          if (scopedPrev.size > 0) {
            previousView =
              buildWindowViewRecordFromCopy(prevWindowState, scopedPrev, changed, prevIndex) ??
              windowViewRecordOf(hostId, prevWindowState, [...scopedPrev], changed)
          }
        }
      : undefined
  )
  // On the first post-hydration save from a seeded copy, workspaces dropped or rerouted during hydration
  // were never in the window's slice and must not emit empty view records that would clear main's views.
  const workspaces =
    isInitialSeeded && rawWorkspaces
      ? filterInitialSeededWorkspaces(rawWorkspaces, windowState, changedVisitWorkspaces)
      : rawWorkspaces
  const rawView =
    workspaces?.size === 0
      ? undefined
      : (buildWindowViewRecordFromCopy(windowState, workspaces, changed, index) ??
        windowViewRecordOf(hostId, windowState, workspaces && [...workspaces], changed))
  const initialVisits = isInitialSeeded ? changedVisitWorkspaces : undefined
  verifyWindowViewRecordOracle(
    hostId,
    previous,
    windowState,
    patch,
    changed,
    rawView,
    initialVisits
  )
  if (!rawView || (!hasVisitChange && !hasWindowViewRecordMaps(rawView))) {
    if (hasEmptiedCopy) {
      emptiedViewHosts.delete(hostId)
    }
    return { patch: stripped }
  }
  const pruned = pruneUnchangedWindowView(previousView, rawView, workspaces, changedVisitWorkspaces)
  if (prevWindowState && rawView && pruned !== rawView) {
    verifyPrunedWindowViewOracle(hostId, prevWindowState, rawView, pruned)
  }
  if (!pruned) {
    return { patch: stripped }
  }
  const view = withoutWaitingDraftWorkspaces(pruned, windowState)
  return { patch: stripped, view, ...(workspaces === null ? { isWholeView: true } : {}) }
}

/** An entries patch without layout fields, with the view of the workspaces whose layout records changed. */
export function entriesWithMainOwnedView(
  hostId: ExecutionHostId,
  slice: WorkspaceSessionPatch,
  patch: WorkspaceSessionEntriesPatch,
  options?: { hasResentKeys?: boolean }
): { patch: WorkspaceSessionEntriesPatch; view?: WindowViewRecord; isWholeView?: boolean } {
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
  if (!mainOwnsLayoutOf(hostId)) {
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
