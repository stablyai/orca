// Per-partition window layout copy state for main-owned session saves.

import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { windowAcknowledgedSessionEntries } from './workspace-session-acknowledged-entries'
import { getDefaultWorkspaceSession } from '../../../../../shared/orca-profiles/constants'
import { isLayoutSessionField } from '../../../../../shared/workspace-layout/persistence/workspace-layout-beside'
import type {
  WorkspaceSessionPatch,
  WorkspaceSessionState
} from '../../../../../shared/workspace-session/workspace-session-state-types'
import type { AppState } from '../../../store/types'
import { PartitionSaveIndex, SEAM_WORKSPACE_KEYED_FIELDS } from './partition-save-index'
import {
  patchUnifiedTabsWithHostDrawnChatLabels,
  type DrawnChatLabelPatch
} from './workspace-session-acknowledged-entries-diff'

/** Whether this partition's saves go without layout fields: main-owned layouts, except a paired server's partition. */
export function mainOwnsLayoutOf(hostId: ExecutionHostId | undefined): boolean {
  // COMPAT(paired-legacy-mirror): older servers without layout.remoteClient.v1 still write layout fields to runtime:*.
  return parseExecutionHostId(hostId ?? null)?.kind !== 'runtime'
}

/**
 * Per partition, the window's own last-built value of each layout field. Saves send only changed fields, so the view
 * record is read from this copy: the first save after a mount builds every field.
 */
export const windowLayoutCopies = new Map<ExecutionHostId, WorkspaceSessionPatch>()
export const partitionSaveIndices = new Map<ExecutionHostId, PartitionSaveIndex>()
// Hosts whose last save failed/skipped (needs whole view) or whose copy lost an emptied field (needs one view).
export const unsettledViewHosts = new Set<ExecutionHostId>()
export const emptiedViewHosts = new Set<ExecutionHostId>()
// Hosts seeded from `session:get` before their first post-hydration save (absent workspaces must not clear main's views).
export const seededInitialViewHosts = new Set<ExecutionHostId>()

export function hasWindowLayoutCopy(hostId: ExecutionHostId): boolean {
  return windowLayoutCopies.has(hostId)
}

/** Seed a main-owned partition's baseline layout copy from `session:get` so the initial save sends only changed view facts. */
export function seedWindowLayoutCopy(
  hostId: ExecutionHostId,
  session: WorkspaceSessionState
): void {
  if (!mainOwnsLayoutOf(hostId)) {
    return
  }
  const layout = Object.fromEntries(
    Object.entries(session).filter(([field]) => isLayoutSessionField(field))
  )
  windowLayoutCopies.set(hostId, layout)
  partitionSaveIndices.get(hostId)?.markDirty()
  unsettledViewHosts.delete(hostId)
  emptiedViewHosts.delete(hostId)
  seededInitialViewHosts.add(hostId)
}

export function syncHostDrawnChatLabelsInWindowLayoutCopy(
  hostId: ExecutionHostId,
  labels: readonly DrawnChatLabelPatch[]
): void {
  const copy = windowLayoutCopies.get(hostId)
  const next =
    copy?.unifiedTabs && patchUnifiedTabsWithHostDrawnChatLabels(copy.unifiedTabs, labels)
  if (next) {
    windowLayoutCopies.set(hostId, {
      ...copy,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: entries are cloned Tab arrays from copy.unifiedTabs.
      unifiedTabs: next as WorkspaceSessionPatch['unifiedTabs']
    })
  }
}

export function markWindowLayoutCopyUnsettled(hostId: ExecutionHostId): void {
  unsettledViewHosts.add(hostId)
  seededInitialViewHosts.delete(hostId)
}

export function clearWindowLayoutCopyUnsettled(hostId: ExecutionHostId, isWholeView = true): void {
  emptiedViewHosts.delete(hostId)
  seededInitialViewHosts.delete(hostId)
  if (isWholeView) {
    unsettledViewHosts.delete(hostId)
  }
}

export function partitionIndexFor(hostId: ExecutionHostId): PartitionSaveIndex {
  let index = partitionSaveIndices.get(hostId)
  if (!index) {
    index = new PartitionSaveIndex()
    partitionSaveIndices.set(hostId, index)
  }
  return index
}

/** A remount starts from whole fields again. */
export function forgetWindowLayoutCopies(): void {
  windowLayoutCopies.clear()
  partitionSaveIndices.clear()
  unsettledViewHosts.clear()
  emptiedViewHosts.clear()
  seededInitialViewHosts.clear()
}

type BaselineRunner = {
  runHydration: (apply: () => void) => void
  runUnifiedTabBaselineUpdate: (apply: () => void) => void
}
let sessionWriteBaselineRunner: BaselineRunner | null = null

export function registerSessionWriteBaselineRunner(runner: BaselineRunner | null): void {
  sessionWriteBaselineRunner = runner
}

export function runWithSessionWriteHydrationBaseline(apply: () => void): void {
  if (sessionWriteBaselineRunner) {
    sessionWriteBaselineRunner.runHydration(apply)
  } else {
    apply()
  }
}

type HydratedWindow = Pick<
  AppState,
  'tabsByWorktree' | 'unifiedTabsByWorktree' | 'browserTabsByWorktree' | 'openFiles'
>

/** The saved session without the layout of workspaces hydration left out: the window has no view of those to report. */
function onlyHeldLayout(
  session: WorkspaceSessionState,
  window: HydratedWindow
): WorkspaceSessionState {
  const withFiles = new Set(window.openFiles.map((file) => file.worktreeId))
  const isHeld = (key: string): boolean =>
    withFiles.has(key) ||
    [window.tabsByWorktree, window.unifiedTabsByWorktree, window.browserTabsByWorktree].some(
      (tabs) => (tabs[key]?.length ?? 0) > 0
    )
  const held = { ...session }
  for (const field of SEAM_WORKSPACE_KEYED_FIELDS) {
    const entries = Object.entries(session[field] ?? {})
    Reflect.set(held, field, Object.fromEntries(entries.filter(([key]) => isHeld(key))))
  }
  return held
}

/** Seed acknowledged entries, window layout copies, and the write-subscriber baseline after startup hydration. */
export function seedHydratedMainOwnedSessionBaselines(
  sessionsByHost: Partial<Record<ExecutionHostId, WorkspaceSessionState>> | undefined,
  window: HydratedWindow
): void {
  for (const [hostId, rawSession] of Object.entries(sessionsByHost ?? {})) {
    if (!rawSession) {
      continue
    }
    const parsedHostId = parseExecutionHostId(hostId)?.id ?? LOCAL_EXECUTION_HOST_ID
    windowAcknowledgedSessionEntries.seed(parsedHostId, rawSession)
    seedWindowLayoutCopy(parsedHostId, onlyHeldLayout(rawSession, window))
  }
  runWithSessionWriteHydrationBaseline(() => {})
}

export function runWithUnifiedTabBaselineUpdate(apply: () => void): void {
  if (sessionWriteBaselineRunner) {
    sessionWriteBaselineRunner.runUnifiedTabBaselineUpdate(apply)
  } else {
    apply()
  }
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
  const fields = Object.keys(patch).filter((field) => isLayoutSessionField(field))
  for (const [hostId, copy] of windowLayoutCopies) {
    if (!hostIds.has(hostId)) {
      windowLayoutCopies.delete(hostId)
      partitionSaveIndices.delete(hostId)
      unsettledViewHosts.delete(hostId)
      emptiedViewHosts.delete(hostId)
      seededInitialViewHosts.delete(hostId)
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
export function windowCopyWith(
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
