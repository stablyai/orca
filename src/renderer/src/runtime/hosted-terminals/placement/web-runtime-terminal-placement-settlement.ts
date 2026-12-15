import { focusedTabSelectionKey } from '@/store/slices/tabs/focused-tab-selection-key'
import { buildFrameDrawnTabSelectionPatch } from '@/store/slices/tabs/frame-drawn-follow-selection'
import { insertUnifiedTabAfterAnchor } from '../../../lib/workspace/tabs/unified-tab-anchor-insertion'
import { useAppStore } from '../../../store/index'
import { isServerFrameDrawnWorkspace } from '../../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import {
  forgetWebSessionTerminalPlacement,
  webTerminalPlacementParentTabId
} from './web-session-terminal-placement'
import {
  isWebTerminalSurfaceTabId,
  toHostSessionTabId,
  toWebTerminalSurfaceTabId
} from '../../../../../shared/workspace-layout/terminal-surface-id'

/** Snapshots key mirrored terminals by the parent tab, so an unknown `parent::leaf` anchor resolves to its parent. */
function anchorUnifiedTabId(worktreeId: string, afterTabId: string): string {
  const known = (useAppStore.getState().unifiedTabsByWorktree[worktreeId] ?? []).some(
    (tab) => tab.id === afterTabId
  )
  return known || !isWebTerminalSurfaceTabId(afterTabId)
    ? afterTabId
    : toWebTerminalSurfaceTabId(webTerminalPlacementParentTabId(toHostSessionTabId(afterTabId)))
}

/** The mirrored tab of a host terminal once it is drawn (bounded poll); null if it never is. */
async function waitForMirroredTerminalTab(worktreeId: string, unifiedTabId: string) {
  const findTab = () =>
    (useAppStore.getState().unifiedTabsByWorktree[worktreeId] ?? []).find(
      (tab) => tab.id === unifiedTabId
    )
  const deadline = Date.now() + 10_000
  while (!findTab() && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  return findTab() ?? null
}

/** Show a created terminal in a frame-drawn workspace, which never reads the mirror's focus intent. */
export async function activateFrameDrawnCreatedTerminal(
  environmentId: string,
  worktreeId: string,
  createdTabId: string
): Promise<void> {
  if (!isServerFrameDrawnWorkspace(environmentId, worktreeId)) {
    return
  }
  const unifiedTabId = toWebTerminalSurfaceTabId(webTerminalPlacementParentTabId(createdTabId))
  const tab = await waitForMirroredTerminalTab(worktreeId, unifiedTabId)
  const state = useAppStore.getState()
  // Why: the user may have moved to another workspace while the host created it.
  if (tab && state.activeWorktreeId === worktreeId) {
    state.activateTab(unifiedTabId, { worktreeId })
  }
}

export function captureFrameDrawnTerminalSelection(
  environmentId: string,
  worktreeId: string
): string | undefined {
  return isServerFrameDrawnWorkspace(environmentId, worktreeId)
    ? focusedTabSelectionKey(useAppStore.getState(), worktreeId)
    : undefined
}

/** Settle the placement once the mirrored tab exists (bounded poll), then consume the record. */
export async function settleWebRuntimeTerminalPlacement(
  environmentId: string,
  worktreeId: string,
  hostTabId: string,
  placement: { groupId?: string; afterTabId?: string; activate: boolean; selection?: string }
): Promise<void> {
  const unifiedTabId = toWebTerminalSurfaceTabId(hostTabId)
  try {
    const tab = await waitForMirroredTerminalTab(worktreeId, unifiedTabId)
    if (!tab) {
      return
    }
    const anchorId = placement.afterTabId
      ? anchorUnifiedTabId(worktreeId, placement.afterTabId)
      : undefined
    const state = useAppStore.getState()
    const groups = state.groupsByWorktree[worktreeId] ?? []
    // Requested group can close during create; use the anchor’s group as caller placement.
    const targetGroup =
      groups.find((group) => group.id === placement.groupId) ??
      (anchorId === undefined
        ? undefined
        : groups.find((group) => group.tabOrder.includes(anchorId)))
    if (!targetGroup) {
      return
    }
    // Caller navigation yields to a tab or group the user selected while the host was creating it.
    const activate =
      placement.activate &&
      (placement.selection === undefined ||
        (state.activeWorktreeId === worktreeId &&
          placement.selection === captureFrameDrawnTerminalSelection(environmentId, worktreeId)))
    if (tab.groupId !== targetGroup.id) {
      // Snapshot may beat placement recording; repair through the same client-owned move as user drags.
      state.moveUnifiedTabToGroup(unifiedTabId, targetGroup.id, {
        activate,
        recordInteraction: false
      })
    } else if (activate && placement.selection !== undefined) {
      const patch = buildFrameDrawnTabSelectionPatch(state, worktreeId, tab)
      if (Object.keys(patch).length > 0) {
        useAppStore.setState(patch)
      }
    }
    if (anchorId) {
      // The create caller owns this insertion; subsequent host snapshots preserve client order.
      insertUnifiedTabAfterAnchor(worktreeId, unifiedTabId, anchorId)
    }
  } finally {
    forgetWebSessionTerminalPlacement({ environmentId, worktreeId, hostTabId })
  }
}
