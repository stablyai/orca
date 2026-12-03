// Direct handoff of sliced command commit records so main's layout projection skips reloading what main just wrote.

import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { wasFoldedRowAdopted } from '../../../../shared/workspace-layout/persistence/workspace-layout-record-patch'
import type { WorkspaceLayoutModel } from '../../../../shared/workspace-layout/workspace-layout-model'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { PartitionHeldLayout } from '../../loading-store/workspace-sessions/held-layouts'

export type CommittedSliceRecord = {
  hostId: ExecutionHostId
  /** Workspaces loaded into the command slice (and present in `model`). */
  sliceKeys: readonly string[]
  /** Post-command layout model produced by applyLayoutCommand. */
  model: WorkspaceLayoutModel
  /** True when the command loaded with heldLayouts (applyCommandToSession). */
  loadedWithViews: boolean
  /** Held views active after the commit when loadedWithViews is true. */
  heldViews?: PartitionHeldLayout
}

/** Keyed by the committed session object so superseded sessions collect automatically. */
const committedBySession = new WeakMap<WorkspaceSessionState, CommittedSliceRecord>()

/** Record a clean sliced commit for direct projection unless folded-row adoption rewrote untouched rows. */
export function recordCleanCommittedSlice(
  session: WorkspaceSessionState | null,
  hostId: ExecutionHostId,
  sliceKeys: readonly string[],
  model: WorkspaceLayoutModel | null,
  loadedWithViews: boolean,
  heldViews?: PartitionHeldLayout,
  patchedSession?: WorkspaceSessionState | null
): void {
  if (
    !ORCA_LAYOUT_OWNER_IS_MAIN ||
    !session ||
    !model ||
    wasFoldedRowAdopted(patchedSession ?? session)
  ) {
    return
  }
  committedBySession.set(session, {
    hostId,
    sliceKeys,
    model,
    loadedWithViews,
    ...(heldViews !== undefined ? { heldViews } : {})
  })
}

export function committedSliceFor(
  session: WorkspaceSessionState
): CommittedSliceRecord | undefined {
  return committedBySession.get(session)
}
