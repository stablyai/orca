// The split in front of a workspace several windows share: saved in each window's view, read back to that window.

import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import type { WindowOwnershipView } from '../../../shared/window-ownership/window-claims'
import { splitSelectionOf } from '../../../shared/window-ownership/window-split-selection'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import {
  resolveWorkspaceShareForKey,
  type SplitWorkspaceShareContext
} from './browser-workspace-ownership-predicate'
import { filterRecordByKeys } from './window-view-record-fence'
import type { FencedWindowViewUpdate } from './window-view-save-fence'

/** A window sharing a workspace keeps its own split in front; the desktop record holds the owner's. */
export function withSharedSplitSelection(
  update: FencedWindowViewUpdate | null,
  activeGroups: Readonly<Record<string, unknown>> | undefined,
  splitShare: SplitWorkspaceShareContext | undefined,
  ownsWorkspace: (ws: string) => boolean
): FencedWindowViewUpdate | null {
  if (!splitShare || !activeGroups) {
    return update
  }
  for (const [ws, groupId] of Object.entries(activeGroups)) {
    if (typeof groupId !== 'string' || ownsWorkspace(ws)) {
      continue
    }
    const share = resolveWorkspaceShareForKey(splitShare, ws)
    if (share.kind === 'groups' && share.groupIds.has(groupId)) {
      return { ...update, split: splitSelectionOf(groupId) }
    }
  }
  return update
}

/** The split each workspace has in front: the owner's from the desktop record, a sharing window's from its view. */
export function projectSplitsInFront(
  stored: WorkspaceSessionState['activeGroupIdByWorktree'],
  view: WindowOwnershipView | undefined,
  partition: ExecutionHostId,
  ownsWorkspace: (ws: string) => boolean,
  splitShare: SplitWorkspaceShareContext | undefined
): Record<string, string> {
  const inFront = { ...filterRecordByKeys(stored, ownsWorkspace) }
  const shared = view?.activeWorkspace
  if (shared?.hostId === partition && view?.split?.activeGroupId) {
    inFront[shared.workspaceKey] ??= view.split.activeGroupId
  }
  // The record can still name a split that has since moved to another window.
  return Object.fromEntries(
    Object.entries(inFront).filter(([workspaceKey, groupId]) => {
      const share = splitShare && resolveWorkspaceShareForKey(splitShare, workspaceKey)
      return share?.kind !== 'groups' || share.groupIds.has(groupId)
    })
  )
}
