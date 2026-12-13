// Per-group, unified-tab, editor-file, and browser-tab canonical matchers for hydrated workspace reuse.

import type { AppState } from '@/store/types'
import { detectLanguage } from '../../../../../shared/editor-language/editor-language-detect'
import { sameJson } from '../../../../../shared/workspace-layout/persistence/workspace-layout-load-report'
import type {
  Tab,
  TabGroupLayoutNode
} from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type {
  PublishedBrowserTab,
  PublishedEditorFile,
  PublishedTab
} from '../../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import { buildOwnedEditorFileId } from '@/store/slices/editor/file-ids/editor-file-ids'
import { shouldHydrateWithOwnedEditorFileId } from '@/store/slices/editor/file-ids/hydrated-editor-file-ids'
import type { OpenFile } from '@/store/slices/editor/types/open-file'

function layoutCoversGroupsExactly(
  node: TabGroupLayoutNode | undefined,
  expectedGroupIds: ReadonlySet<string>,
  seen: Set<string>
): boolean {
  if (!node) {
    return false
  }
  if (node.type === 'leaf') {
    if (!expectedGroupIds.has(node.groupId) || seen.has(node.groupId)) {
      return false
    }
    seen.add(node.groupId)
    return true
  }
  return (
    layoutCoversGroupsExactly(node.first, expectedGroupIds, seen) &&
    layoutCoversGroupsExactly(node.second, expectedGroupIds, seen)
  )
}

export type HydratedTabPlacement = { groupId: string; sortOrder: number }

export function matchHydratedGroups(
  state: AppState,
  key: string,
  layout: {
    groups: readonly { id: string; tabIds: readonly string[] }[]
    groupLayout?: TabGroupLayoutNode
  },
  isTabHeld: (workspace: string, id: string) => boolean
): Map<string, HydratedTabPlacement> | null {
  const groups = state.groupsByWorktree[key]
  if (!groups || groups.length !== layout.groups.length) {
    return null
  }
  const groupIds = new Set<string>()
  const tabPlacementById = new Map<string, HydratedTabPlacement>()
  for (let i = 0; i < layout.groups.length; i += 1) {
    const group = groups[i]!
    const pg = layout.groups[i]!
    if (
      group.id !== pg.id ||
      group.worktreeId !== key ||
      groupIds.has(group.id) ||
      pg.tabIds.length === 0 ||
      group.tabOrder.length !== pg.tabIds.length ||
      isTabHeld(key, group.id)
    ) {
      return null
    }
    groupIds.add(group.id)
    for (let j = 0; j < pg.tabIds.length; j += 1) {
      const tabId = pg.tabIds[j]!
      if (group.tabOrder[j] !== tabId || tabPlacementById.has(tabId)) {
        return null
      }
      tabPlacementById.set(tabId, { groupId: group.id, sortOrder: j })
    }
    if (!group.activeTabId || tabPlacementById.get(group.activeTabId)?.groupId !== group.id) {
      return null
    }
    if (group.recentTabIds !== undefined) {
      const seenRecent = new Set<string>()
      for (const id of group.recentTabIds) {
        if (tabPlacementById.get(id)?.groupId !== group.id || seenRecent.has(id)) {
          return null
        }
        seenRecent.add(id)
      }
    }
  }
  const activeGroupId = state.activeGroupIdByWorktree[key]
  if (!activeGroupId || !groupIds.has(activeGroupId)) {
    return null
  }
  const currentGroupLayout = state.layoutByWorktree[key]
  if (layout.groupLayout) {
    if (
      !currentGroupLayout ||
      !sameJson(currentGroupLayout, layout.groupLayout) ||
      !layoutCoversGroupsExactly(layout.groupLayout, groupIds, new Set())
    ) {
      return null
    }
  } else if (
    groups.length !== 1 ||
    !currentGroupLayout ||
    currentGroupLayout.type !== 'leaf' ||
    currentGroupLayout.groupId !== groups[0]!.id
  ) {
    return null
  }
  return tabPlacementById
}

export function samePublishedBrowserTab(
  current: AppState['browserTabsByWorktree'][string][number],
  published: PublishedBrowserTab,
  pages: AppState['browserPagesByWorkspace'][string] | undefined,
  remoteHandles: AppState['remoteBrowserPageHandlesByPageId']
): boolean {
  if (!pages || pages.length === 0 || published.clientHost !== undefined) {
    return false
  }
  for (const page of pages) {
    if (page.id in remoteHandles) {
      return false
    }
  }
  const pageIds = pages.map((page) => page.id)
  return (
    current.id === published.id &&
    current.label === published.label &&
    current.sessionProfileId === published.sessionProfileId &&
    current.sessionPartition === published.sessionPartition &&
    sameJson(current.clientHost, published.clientHost) &&
    sameJson(current.pageIds, pageIds) &&
    (published.pageIds === undefined || sameJson(current.pageIds, published.pageIds))
  )
}

export function samePublishedEditorFile(
  file: OpenFile,
  published: PublishedEditorFile,
  key: string,
  fileIdCounts: ReadonlyMap<string, number>,
  filePathCounts: ReadonlyMap<string, number>,
  editorDrafts: AppState['editorDrafts']
): boolean {
  if (
    file.isUntitled === true ||
    file.id in editorDrafts ||
    file.mode !== 'edit' ||
    (fileIdCounts.get(file.id) ?? 0) !== 1 ||
    (filePathCounts.get(file.filePath) ?? 0) !== 1
  ) {
    return false
  }
  const isReadOnly = published.readOnly === true
  const expectedId = shouldHydrateWithOwnedEditorFileId(key, published.runtimeEnvironmentId)
    ? buildOwnedEditorFileId(published.filePath, key, published.runtimeEnvironmentId)
    : published.filePath
  return (
    file.id === expectedId &&
    file.filePath === published.filePath &&
    file.relativePath === published.relativePath &&
    file.worktreeId === key &&
    file.language === detectLanguage(published.relativePath || published.filePath) &&
    (file.readOnly === true) === isReadOnly &&
    (file.liveTail === true) === (isReadOnly && published.liveTail === true) &&
    file.runtimeEnvironmentId === published.runtimeEnvironmentId &&
    file.externalSshTargetId === published.externalSshTargetId
  )
}

export type UnifiedTabMatchResult = 'mismatch' | 'exact' | 'normalize'

export function matchesUnifiedTab(
  current: Tab,
  published: PublishedTab,
  key: string,
  groupId: string,
  sortOrder: number
): UnifiedTabMatchResult {
  const expectedQuickCommand = published.quickCommandLabel?.trim() || undefined
  const execMatches = current.executionHostId === published.executionHostId
  const execNormalizable =
    !execMatches && current.executionHostId === undefined && published.executionHostId !== undefined
  const viewModeMatches = current.viewMode === published.viewMode
  const viewModeNormalizable =
    !viewModeMatches &&
    current.viewMode === undefined &&
    published.kind === 'terminal' &&
    published.viewMode === 'terminal'
  if (
    current.id !== published.id ||
    current.entityId !== published.entityId ||
    current.worktreeId !== key ||
    current.groupId !== groupId ||
    current.contentType !== published.kind ||
    (!execMatches && !execNormalizable) ||
    current.sortOrder !== sortOrder ||
    current.createdAt !== published.createdAt ||
    current.customLabel !== published.customTitle ||
    current.color !== published.color ||
    current.isPinned !== published.isPinned ||
    (!viewModeMatches && !viewModeNormalizable) ||
    current.isPreview !== published.isPreview ||
    current.agentSessionAgent !== published.agentSessionAgent ||
    current.quickCommandLabel !== expectedQuickCommand ||
    current.generatedLabel !== published.generatedTitle ||
    !sameJson(current.aiVaultTitle, published.aiVaultTitle)
  ) {
    return 'mismatch'
  }
  return execNormalizable || viewModeNormalizable ? 'normalize' : 'exact'
}
