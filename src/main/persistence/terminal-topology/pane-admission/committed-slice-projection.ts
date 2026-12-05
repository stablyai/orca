// Direct handoff of sliced command commit records so main's layout projection skips reloading what main just wrote.

import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { wasFoldedRowAdopted } from '../../../../shared/workspace-layout/persistence/workspace-layout-record-patch'
import type { WorkspaceLayoutModel } from '../../../../shared/workspace-layout/workspace-layout-model'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'

export type CommittedSliceRecord = {
  hostId: WorkspaceSessionPartitionId
  /** Workspaces loaded into the command slice (and present in `model`). */
  sliceKeys: readonly string[]
  /** Post-command layout model produced by applyLayoutCommand. */
  model: WorkspaceLayoutModel
}

/** Keyed by the committed session object so superseded sessions collect automatically. */
const committedBySession = new WeakMap<WorkspaceSessionState, CommittedSliceRecord>()

/** Record a clean sliced commit for direct projection unless folded-row adoption rewrote untouched rows. */
export function recordCleanCommittedSlice(
  session: WorkspaceSessionState | null,
  hostId: WorkspaceSessionPartitionId,
  sliceKeys: readonly string[],
  model: WorkspaceLayoutModel | null,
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
  committedBySession.set(session, { hostId, sliceKeys, model })
}

export function committedSliceFor(
  session: WorkspaceSessionState
): CommittedSliceRecord | undefined {
  return committedBySession.get(session)
}
