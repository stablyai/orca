// Honor explicit server `navigationIntent: 'follow'` in the window that owns a frame-drawn workspace.

import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import type { RuntimeMobileSessionTabsResult } from '#shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  currentWindowKey,
  isCurrentTabWindowWorkspace,
  isWorkspaceOwnedByThisWindow,
  ownerWindowKeyOfAgentSession,
  ownerWindowKeyOfTab
} from '@/lib/workspace/ownership/window-ownership-client'
import { buildFrameDrawnTabSelectionPatch } from '@/store/slices/tabs/frame-drawn-follow-selection'
import type { WebSessionTabsSyncState } from '../state'
import { isWebSessionTabsWorktreeRemovalFrame } from '../tracking/session-tabs-inventory-absence'
import {
  clearPendingFrameDrawnFollow,
  recordPendingFrameDrawnFollow,
  resolveFrameDrawnFollowTab,
  toFrameDrawnFollowTarget,
  workspaceFollowSelectionKey,
  type FrameDrawnFollowTarget
} from './frame-drawn-follow-intent'
import { frameDrawnServerWorkspaceIds } from './frame-drawn-server-workspace-set'

function isOwnedFrameDrawnServerWorkspace(environmentId: string, worktreeId: string): boolean {
  if (!frameDrawnServerWorkspaceIds(environmentId)?.has(worktreeId)) {
    return false
  }
  const hostId = toRuntimeExecutionHostId(environmentId)
  return (
    isWorkspaceOwnedByThisWindow(worktreeId, hostId) ||
    isCurrentTabWindowWorkspace(worktreeId, hostId)
  )
}

function isFollowTargetOwnedByThisWindow(
  environmentId: string,
  worktreeId: string,
  target: FrameDrawnFollowTarget
): boolean {
  const hostId = toRuntimeExecutionHostId(environmentId)
  const owner =
    target.kind === 'agent-session'
      ? ownerWindowKeyOfAgentSession(worktreeId, target.sessionId, hostId)
      : target.kind === 'terminal'
        ? ownerWindowKeyOfTab(worktreeId, target.desktopTabId, hostId)
        : ownerWindowKeyOfTab(worktreeId, target.hostTabId, hostId)
  return owner === currentWindowKey()
}

export function buildFrameDrawnWorkspaceFollowPatch(
  state: WebSessionTabsSyncState,
  snapshot: RuntimeMobileSessionTabsResult,
  environmentId: string,
  worktreeId: string
): Partial<WebSessionTabsSyncState> {
  if (
    snapshot.navigationIntent !== 'follow' ||
    isWebSessionTabsWorktreeRemovalFrame(snapshot) ||
    !snapshot.activeTabId ||
    !isOwnedFrameDrawnServerWorkspace(environmentId, worktreeId)
  ) {
    return {}
  }
  const followTab = snapshot.tabs.find((tab) => tab.id === snapshot.activeTabId) ?? null
  if (!followTab) {
    return {}
  }
  const target = toFrameDrawnFollowTarget(followTab)
  const desktopTab = resolveFrameDrawnFollowTab(state, worktreeId, environmentId, target)
  if (desktopTab) {
    clearPendingFrameDrawnFollow(worktreeId)
    return buildFrameDrawnTabSelectionPatch(
      state,
      worktreeId,
      desktopTab,
      target.kind === 'terminal' ? target.leafId : undefined
    )
  }
  // Why: session.tabs follow can arrive before the layout frame that draws a newly created tab.
  followFrameDrawnTargetWhenDrawn(state, environmentId, worktreeId, target)
  return {}
}

/** Selects the target with the frame that draws it, unless the user navigates in the workspace first. */
export function followFrameDrawnTargetWhenDrawn(
  state: Parameters<typeof workspaceFollowSelectionKey>[0],
  environmentId: string,
  worktreeId: string,
  target: FrameDrawnFollowTarget,
  options?: { expiresAt?: number }
): () => void {
  if (
    isOwnedFrameDrawnServerWorkspace(environmentId, worktreeId) &&
    isFollowTargetOwnedByThisWindow(environmentId, worktreeId, target)
  ) {
    return recordPendingFrameDrawnFollow({
      environmentId,
      worktreeId,
      target,
      selection: workspaceFollowSelectionKey(state, worktreeId),
      recordedAt: Date.now(),
      ...(options?.expiresAt !== undefined ? { expiresAt: options.expiresAt } : {})
    })
  }
  return () => {}
}
