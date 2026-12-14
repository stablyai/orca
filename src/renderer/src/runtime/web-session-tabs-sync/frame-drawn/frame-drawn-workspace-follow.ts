// Honor explicit server `navigationIntent: 'follow'` in the window that owns a frame-drawn workspace.

import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { RuntimeMobileSessionTabsResult } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { Tab } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { collectLeafIds } from '../../../../../shared/workspace-layout/terminal-topology/terminal-pane-layout-tree'
import {
  currentWindowKey,
  isCurrentTabWindowWorkspace,
  isWorkspaceOwnedByThisWindow,
  ownerWindowKeyOfAgentSession,
  ownerWindowKeyOfTab
} from '@/lib/workspace/ownership/window-ownership-client'
import { recordRecentTabActivation } from '@/store/slices/tabs/tab-selection-history'
import { deriveActiveSurfaceForWorktree } from '@/store/slices/tabs/tabs-surface'
import { ownsGlobalSelection } from '@/store/workspaces/selection/global-selection-owner'
import type { WebSessionTabsBatchContext, WebSessionTabsSyncState } from '../state'
import {
  finishPresentationRecord,
  presentationRecordDraft,
  withWorktreeTabEntry
} from '../snapshots/presentation-record-drafts'
import { sameStringArray, withWorktreeEntry } from '../snapshots/state-equality-core'
import { isWebSessionTabsWorktreeRemovalFrame } from '../tracking/session-tabs-inventory-absence'
import {
  clearPendingFrameDrawnFollow,
  recordPendingFrameDrawnFollow,
  resolveFrameDrawnFollowTab,
  toFrameDrawnFollowTarget,
  type FrameDrawnFollowTarget
} from './frame-drawn-follow-intent'
import { frameDrawnServerWorkspaceIds } from './frame-drawn-server-workspace-set'

function workspaceTabSelectionKey(
  state: Pick<WebSessionTabsSyncState, 'activeGroupIdByWorktree' | 'groupsByWorktree'>,
  worktreeId: string
): string {
  const groups = (state.groupsByWorktree[worktreeId] ?? []).map(
    (group) => `${group.id}:${group.activeTabId ?? ''}`
  )
  return `${state.activeGroupIdByWorktree[worktreeId] ?? ''}|${groups.join(',')}`
}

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

function buildFrameDrawnFollowSelectionPatch(
  state: WebSessionTabsSyncState,
  worktreeId: string,
  tab: Tab,
  leafId: string | undefined,
  batchContext?: WebSessionTabsBatchContext
): Partial<WebSessionTabsSyncState> {
  const existingGroups = state.groupsByWorktree[worktreeId] ?? []
  const targetGroup =
    existingGroups.find((group) => group.id === tab.groupId) ??
    existingGroups.find((group) => group.tabOrder.includes(tab.id)) ??
    null
  if (!targetGroup) {
    return {}
  }

  let groupsChanged = false
  const nextGroups = existingGroups.map((group) => {
    if (group.id !== targetGroup.id) {
      return group
    }
    const nextRecentTabIds = recordRecentTabActivation(
      group.recentTabIds,
      group.tabOrder,
      group.activeTabId,
      tab.id
    )
    if (
      group.activeTabId === tab.id &&
      sameStringArray(group.recentTabIds ?? [], nextRecentTabIds)
    ) {
      return group
    }
    groupsChanged = true
    return {
      ...group,
      activeTabId: tab.id,
      recentTabIds: nextRecentTabIds
    }
  })

  const nextGroupsByWorktree = groupsChanged
    ? withWorktreeTabEntry(
        state,
        'groupsByWorktree',
        worktreeId,
        nextGroups,
        () => false,
        batchContext
      )
    : state.groupsByWorktree
  const nextActiveGroupIdByWorktree = withWorktreeTabEntry(
    state,
    'activeGroupIdByWorktree',
    worktreeId,
    targetGroup.id,
    (current, next) => current === next,
    batchContext
  )

  let nextTerminalLayoutsByTabId = state.terminalLayoutsByTabId
  if (tab.contentType === 'terminal' && leafId) {
    const currentLayout = state.terminalLayoutsByTabId[tab.entityId]
    if (
      currentLayout &&
      currentLayout.activeLeafId !== leafId &&
      collectLeafIds(currentLayout.root).includes(leafId)
    ) {
      const draft = presentationRecordDraft(state, 'terminalLayoutsByTabId', batchContext)
      draft.set(tab.entityId, { ...currentLayout, activeLeafId: leafId })
      nextTerminalLayoutsByTabId = finishPresentationRecord(
        state,
        'terminalLayoutsByTabId',
        draft,
        batchContext
      )
    }
  }

  const withGroup: WebSessionTabsSyncState = {
    ...state,
    groupsByWorktree: nextGroupsByWorktree,
    activeGroupIdByWorktree: nextActiveGroupIdByWorktree,
    terminalLayoutsByTabId: nextTerminalLayoutsByTabId
  }
  const derived = deriveActiveSurfaceForWorktree(withGroup, worktreeId, targetGroup.id)

  const nextActiveTabIdByWorktree = withWorktreeEntry(
    state,
    'activeTabIdByWorktree',
    worktreeId,
    derived.activeTabId,
    (current, next) => (current ?? null) === next,
    batchContext,
    false
  )
  const nextActiveBrowserTabIdByWorktree = withWorktreeEntry(
    state,
    'activeBrowserTabIdByWorktree',
    worktreeId,
    derived.activeBrowserTabId,
    (current, next) => (current ?? null) === next,
    batchContext,
    false
  )
  const nextActiveFileIdByWorktree = withWorktreeEntry(
    state,
    'activeFileIdByWorktree',
    worktreeId,
    derived.activeFileId,
    (current, next) => (current ?? null) === next,
    batchContext,
    false
  )
  const nextActiveTabTypeByWorktree = withWorktreeEntry(
    state,
    'activeTabTypeByWorktree',
    worktreeId,
    derived.activeTabType,
    (current, next) => current === next,
    batchContext
  )

  const patch: Partial<WebSessionTabsSyncState> = {}
  if (nextGroupsByWorktree !== state.groupsByWorktree) {
    patch.groupsByWorktree = nextGroupsByWorktree
  }
  if (nextActiveGroupIdByWorktree !== state.activeGroupIdByWorktree) {
    patch.activeGroupIdByWorktree = nextActiveGroupIdByWorktree
  }
  if (nextTerminalLayoutsByTabId !== state.terminalLayoutsByTabId) {
    patch.terminalLayoutsByTabId = nextTerminalLayoutsByTabId
  }
  if (nextActiveTabIdByWorktree !== state.activeTabIdByWorktree) {
    patch.activeTabIdByWorktree = nextActiveTabIdByWorktree
  }
  if (nextActiveBrowserTabIdByWorktree !== state.activeBrowserTabIdByWorktree) {
    patch.activeBrowserTabIdByWorktree = nextActiveBrowserTabIdByWorktree
  }
  if (nextActiveFileIdByWorktree !== state.activeFileIdByWorktree) {
    patch.activeFileIdByWorktree = nextActiveFileIdByWorktree
  }
  if (nextActiveTabTypeByWorktree !== state.activeTabTypeByWorktree) {
    patch.activeTabTypeByWorktree = nextActiveTabTypeByWorktree
  }
  if (ownsGlobalSelection(state, worktreeId)) {
    if (state.activeTabId !== derived.activeTabId) {
      patch.activeTabId = derived.activeTabId
    }
    if (state.activeBrowserTabId !== derived.activeBrowserTabId) {
      patch.activeBrowserTabId = derived.activeBrowserTabId
    }
    if (state.activeFileId !== derived.activeFileId) {
      patch.activeFileId = derived.activeFileId
    }
    if (state.activeTabType !== derived.activeTabType) {
      patch.activeTabType = derived.activeTabType
    }
  }
  return patch
}

export function buildFrameDrawnWorkspaceFollowPatch(
  state: WebSessionTabsSyncState,
  snapshot: RuntimeMobileSessionTabsResult,
  environmentId: string,
  worktreeId: string,
  batchContext?: WebSessionTabsBatchContext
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
    return buildFrameDrawnFollowSelectionPatch(
      state,
      worktreeId,
      desktopTab,
      target.kind === 'terminal' ? target.leafId : undefined,
      batchContext
    )
  }
  // Why: session.tabs follow can arrive before the layout frame that draws a newly created tab.
  if (isFollowTargetOwnedByThisWindow(environmentId, worktreeId, target)) {
    recordPendingFrameDrawnFollow({
      environmentId,
      worktreeId,
      target,
      selection: workspaceTabSelectionKey(state, worktreeId),
      recordedAt: Date.now()
    })
  }
  return {}
}
