// On the main-owned layout path a window's saves carry no layout fields: main owns those records. What the window
// still owns (selection, focus, drafts, the facts it reports) goes as a view record of the workspaces whose records changed.

import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '../../../../../shared/orca-profiles/constants'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import {
  isLayoutSessionField,
  withoutLayoutSessionFields
} from '../../../../../shared/workspace-layout/persistence/workspace-layout-beside'
import {
  viewRecordWorkspacesOf,
  windowViewRecordOf,
  type WindowViewRecord
} from '../../../../../shared/workspace-layout/persistence/window-view-record'
import type { WorkspaceSessionEntriesPatch } from '../../../../../shared/workspace-session/workspace-session-entries-patch'
import type {
  WorkspaceSessionPatch,
  WorkspaceSessionState
} from '../../../../../shared/workspace-session/workspace-session-state-types'

/** Whether this partition's saves go without layout fields: main-owned layouts, except a paired server's partition. */
function mainOwnsLayoutOf(hostId: ExecutionHostId | undefined): boolean {
  return ORCA_LAYOUT_OWNER_IS_MAIN && parseExecutionHostId(hostId ?? null)?.kind !== 'runtime'
}

/**
 * Per partition, the window's own last-built value of each layout field. Saves send only changed fields, so the view
 * record is read from this copy: the first save after a mount builds every field.
 */
const windowLayoutCopies = new Map<ExecutionHostId, WorkspaceSessionPatch>()

/** A remount starts from whole fields again. */
export function forgetWindowLayoutCopies(): void {
  windowLayoutCopies.clear()
}

/** The window's copy of the partition with this save's layout fields; the save's own fields win. */
function windowCopyWith(
  hostId: ExecutionHostId,
  slice: WorkspaceSessionPatch
): WorkspaceSessionState {
  const layout = Object.fromEntries(
    Object.entries(slice).filter(([field]) => isLayoutSessionField(field))
  )
  const copy = { ...windowLayoutCopies.get(hostId), ...layout }
  windowLayoutCopies.set(hostId, copy)
  return { ...getDefaultWorkspaceSession(), ...copy, ...slice }
}

/** A full snapshot (session:set, shutdown staging) without layout fields, with every workspace's view. */
export function withMainOwnedView<
  T extends { state: WorkspaceSessionState; hostId?: ExecutionHostId }
>(snapshot: T): T & { view?: WindowViewRecord } {
  if (!mainOwnsLayoutOf(snapshot.hostId)) {
    return snapshot
  }
  const hostId = snapshot.hostId ?? LOCAL_EXECUTION_HOST_ID
  return {
    ...snapshot,
    state: withoutLayoutSessionFields(snapshot.state),
    view: windowViewRecordOf(hostId, windowCopyWith(hostId, snapshot.state), null)
  }
}

/** A whole-field patch without layout fields, with every workspace's view when it carried any. */
export function patchWithMainOwnedView(
  hostId: ExecutionHostId,
  slice: WorkspaceSessionPatch
): { patch: WorkspaceSessionPatch; view?: WindowViewRecord } {
  if (
    !mainOwnsLayoutOf(hostId) ||
    !Object.keys(slice).some((field) => isLayoutSessionField(field))
  ) {
    return { patch: mainOwnsLayoutOf(hostId) ? withoutLayoutSessionFields(slice) : slice }
  }
  const changed = new Set(Object.keys(slice))
  return {
    patch: withoutLayoutSessionFields(slice),
    view: windowViewRecordOf(hostId, windowCopyWith(hostId, slice), null, changed)
  }
}

function withoutLayoutEntries(patch: WorkspaceSessionEntriesPatch): WorkspaceSessionEntriesPatch {
  const entries = Object.fromEntries(
    Object.entries(patch.entries).filter(([field]) => !isLayoutSessionField(field))
  )
  return { fields: withoutLayoutSessionFields(patch.fields), entries }
}

/** An entries patch without layout fields, with the view of the workspaces whose layout records changed. */
export function entriesWithMainOwnedView(
  hostId: ExecutionHostId,
  slice: WorkspaceSessionPatch,
  patch: WorkspaceSessionEntriesPatch
): { patch: WorkspaceSessionEntriesPatch; view?: WindowViewRecord } {
  if (!mainOwnsLayoutOf(hostId)) {
    return { patch }
  }
  const window = windowCopyWith(hostId, slice)
  const workspaces = viewRecordWorkspacesOf(window, patch)
  const stripped = withoutLayoutEntries(patch)
  if (workspaces?.size === 0) {
    return { patch: stripped }
  }
  const changed = new Set([...Object.keys(patch.fields), ...Object.keys(patch.entries)])
  return {
    patch: stripped,
    view: windowViewRecordOf(hostId, window, workspaces && [...workspaces], changed)
  }
}
