import { editorTabContentTypeForMode, isEditorTabContentType } from './editor-tab-content-type'
import { ownsGlobalSelection } from '../../../workspaces/selection/global-selection-owner'
import { pickAdjacentEditorOpenGroupId } from './editor-open-adjacent-group'
import {
  captureLinkOpenIntent,
  isLiveLinkOpenGroup,
  liveLinkOpenGroupIds
} from '@/lib/links/placement/link-open-intent'
import type { LinkPlacementState } from '@/lib/links/placement/link-open-intent'
import { collectTabGroupLayoutGroupIds } from '../../../../../../shared/workspace-layout/tab-groups/tab-group-moves'
import { resolveLinkOpenSidePlacement } from '@/lib/links/placement/adjacent-link-open-group'
import { toVisibleTabType } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { AppState } from '../../../types'
import type {
  Tab,
  TabGroup,
  WorkspaceVisibleTabType
} from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { OpenFile } from '../types/open-file'
import type { EditorOpenLinkIntent } from '../types/editor-open-link-intent'
import type { TabSplitTarget } from '../../tabs/tabs-slice-contract'
import { opensLinksAsTab } from '../../../../../../shared/browser/navigation/browser-link-opening-settings'

export function captureEditorOpenLinkIntent(
  state: Pick<AppState, 'unifiedTabsByWorktree'>,
  workspaceId: string,
  sourceTabId: string | null | undefined,
  options?: { explicitSourceGroup?: boolean }
): EditorOpenLinkIntent | null {
  const captured = captureLinkOpenIntent(state, workspaceId, sourceTabId, options)
  if (!captured) {
    return null
  }
  return {
    workspaceId: captured.workspaceId,
    sourceTabId: captured.sourceTabId,
    hostId: captured.hostId,
    ...(captured.targetGroupId ? { targetGroupId: captured.targetGroupId } : {})
  }
}

export function getGroupActiveTab(group: TabGroup, tabsById: Map<string, Tab>): Tab | null {
  return group.activeTabId ? (tabsById.get(group.activeTabId) ?? null) : null
}

export function getMostRecentEditorTabForGroup(
  group: TabGroup,
  tabsById: Map<string, Tab>
): Tab | null {
  const seen = new Set<string>()
  const candidateIdLists = [group.recentTabIds ?? [], group.tabOrder]
  for (const candidateIds of candidateIdLists) {
    for (let index = candidateIds.length - 1; index >= 0; index -= 1) {
      const tabId = candidateIds[index]
      if (!tabId || seen.has(tabId)) {
        continue
      }
      seen.add(tabId)
      const tab = tabsById.get(tabId)
      if (tab?.groupId === group.id && isEditorTabContentType(tab.contentType)) {
        return tab
      }
    }
  }
  return null
}

export function resolveEditorOpenTargetGroupId(
  state: Pick<AppState, 'activeGroupIdByWorktree' | 'groupsByWorktree' | 'unifiedTabsByWorktree'>,
  worktreeId: string,
  explicitTargetGroupId?: string
): string | undefined {
  const groups = state.groupsByWorktree?.[worktreeId] ?? []
  // Why: a target captured before its split closed must route like an untargeted open, not into a dead group.
  if (explicitTargetGroupId && groups.some((group) => group.id === explicitTargetGroupId)) {
    return explicitTargetGroupId
  }
  if (groups.length === 0) {
    return undefined
  }

  const fallbackGroup = groups[0]
  if (!fallbackGroup) {
    return undefined
  }
  const tabsById = new Map(
    (state.unifiedTabsByWorktree?.[worktreeId] ?? []).map((tab) => [tab.id, tab])
  )
  const activeGroup =
    groups.find((group) => group.id === state.activeGroupIdByWorktree?.[worktreeId]) ??
    fallbackGroup
  const activeTab = getGroupActiveTab(activeGroup, tabsById)
  const activeKind = activeTab ? toVisibleTabType(activeTab.contentType) : null
  // Only focused agent panes (terminal or chat) defer to existing editors; other pane kinds open where the user looks (#6891).
  if (activeKind !== 'terminal' && activeKind !== 'agent-session') {
    return activeGroup.id
  }

  // Why: reuse an existing editor pane rather than turning a focused agent pane into an editor tab.
  const visibleEditorGroup = groups.find((group) => {
    if (group.id === activeGroup.id) {
      return false
    }
    const groupActiveTab = getGroupActiveTab(group, tabsById)
    return groupActiveTab ? isEditorTabContentType(groupActiveTab.contentType) : false
  })
  if (visibleEditorGroup) {
    return visibleEditorGroup.id
  }

  const recentEditorGroup = groups.find(
    (group) => group.id !== activeGroup.id && getMostRecentEditorTabForGroup(group, tabsById)
  )
  return recentEditorGroup?.id ?? activeGroup.id
}

export function liveLayoutGroupIds(
  state: {
    layoutByWorktree?: LinkPlacementState['layoutByWorktree']
    groupsByWorktree?: Record<string, readonly Pick<TabGroup, 'id'>[]>
  },
  worktreeId: string
): Set<string> {
  const layout = state.layoutByWorktree?.[worktreeId]
  const groupIds = new Set((state.groupsByWorktree?.[worktreeId] ?? []).map((group) => group.id))
  if (!layout) {
    return groupIds
  }
  return new Set([...collectTabGroupLayoutGroupIds(layout)].filter((id) => groupIds.has(id)))
}

export type EditorLinkOpenPlacement =
  | { kind: 'group'; groupId: string }
  | { kind: 'split'; split: TabSplitTarget }
  | { kind: 'default' }
  | { kind: 'refused' }

/** A visible view of the file wins, then the source pane's own view, then any live pane's, then the source pane. */
function pickTabModeEditorGroupId(
  state: LinkPlacementState,
  worktreeId: string,
  sourceGroupId: string,
  fileId: string,
  mode: OpenFile['mode']
): string | null {
  const live = liveLinkOpenGroupIds(state, worktreeId)
  const contentType = editorTabContentTypeForMode(mode)
  const fileTabs = (state.unifiedTabsByWorktree?.[worktreeId] ?? []).filter(
    (tab) => tab.entityId === fileId && tab.contentType === contentType && live.has(tab.groupId)
  )
  const groups = state.groupsByWorktree?.[worktreeId] ?? []
  const visible = fileTabs.find((tab) =>
    groups.some((group) => group.id === tab.groupId && group.activeTabId === tab.id)
  )
  const inSource = fileTabs.find((tab) => tab.groupId === sourceGroupId)
  return (
    visible?.groupId ??
    inSource?.groupId ??
    fileTabs[0]?.groupId ??
    (live.has(sourceGroupId) ? sourceGroupId : null)
  )
}

/** Honor/refuse explicit captured targets; automatic links rank around source’s current group. */
export function resolveEditorLinkOpenPlacement(
  state: LinkPlacementState & Pick<AppState, 'settings'>,
  worktreeId: string,
  intent: EditorOpenLinkIntent,
  fileId: string,
  mode: OpenFile['mode']
): EditorLinkOpenPlacement {
  if (intent.targetGroupId) {
    return intent.workspaceId === worktreeId &&
      isLiveLinkOpenGroup(state, worktreeId, intent.targetGroupId)
      ? { kind: 'group', groupId: intent.targetGroupId }
      : { kind: 'refused' }
  }
  // Why: groups in another workspace's layout have no spatial relationship to the source.
  if (intent.workspaceId !== worktreeId) {
    return { kind: 'default' }
  }
  const layout = state.layoutByWorktree?.[worktreeId]
  const tabs = state.unifiedTabsByWorktree?.[worktreeId] ?? []
  const source = tabs.find((tab) => tab.id === intent.sourceTabId)
  // Why: a closed or re-hosted source falls back to defaults, never to its stale initial group.
  if (!layout || !source || (source.executionHostId ?? null) !== intent.hostId) {
    return { kind: 'default' }
  }
  // "Open links as: Tab" reuses an open view of the file like HTML links, else opens in the clicked pane.
  if (opensLinksAsTab(state.settings)) {
    const groupId = pickTabModeEditorGroupId(state, worktreeId, source.groupId, fileId, mode)
    return groupId ? { kind: 'group', groupId } : { kind: 'default' }
  }
  const groupId = pickAdjacentEditorOpenGroupId({
    layout,
    groups: state.groupsByWorktree?.[worktreeId] ?? [],
    tabs,
    sourceGroupId: source.groupId,
    fileId,
    contentType: editorTabContentTypeForMode(mode)
  })
  if (
    groupId === source.groupId &&
    !tabs.some(
      (tab) =>
        tab.groupId === groupId &&
        tab.entityId === fileId &&
        tab.contentType === editorTabContentTypeForMode(mode)
    )
  ) {
    const placement = resolveLinkOpenSidePlacement({
      layout,
      groups: state.groupsByWorktree?.[worktreeId] ?? [],
      sourceGroupId: source.groupId
    })
    if (placement && 'split' in placement) {
      return { kind: 'split', split: placement.split }
    }
  }
  return groupId ? { kind: 'group', groupId } : { kind: 'default' }
}

export function buildEditorActiveResult(
  state: Pick<AppState, 'activeFileIdByWorktree' | 'activeTabTypeByWorktree' | 'activeWorktreeId'>,
  worktreeId: string,
  fileId: string
): {
  activeFileId?: string
  activeTabType?: 'editor'
  activeFileIdByWorktree: Record<string, string | null>
  activeTabTypeByWorktree: Record<string, WorkspaceVisibleTabType>
} {
  return {
    // Why: only the on-screen worktree owns the main editor; a background or floating open updates only the per-worktree maps.
    ...(ownsGlobalSelection(state, worktreeId)
      ? { activeFileId: fileId, activeTabType: 'editor' as const }
      : {}),
    activeFileIdByWorktree: { ...state.activeFileIdByWorktree, [worktreeId]: fileId },
    activeTabTypeByWorktree: { ...state.activeTabTypeByWorktree, [worktreeId]: 'editor' }
  }
}
