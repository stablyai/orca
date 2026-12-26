import { getPaletteWorktreeIdentity, isPaletteCurrentWorktree } from '../palette-repo-resolution'
import {
  findDuplicateIds,
  getUnifiedTabPaletteExecutionHostId,
  isUnifiedTabOwnedByWorktree
} from '../../ownership/unified-tab-host-ownership'
import { isWorkspaceTabContentType } from './workspace-tab-palette-content-type'
import { getActiveUnifiedTabId, isCurrentWorkspaceTab } from './workspace-tab-palette-current-tab'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import type {
  BuildSearchableWorkspaceTabsOptions,
  SearchableWorkspaceTab,
  WorkspaceTabContentType
} from './workspace-tab-search-types'
import {
  createWorkspaceTabBuildScope,
  type WorkspaceTabBuildScope,
  type WorkspaceTabPaletteBuildContext
} from './workspace-tab-palette-build-scope'
import { createWorktreeTabScope, describeTab } from './workspace-tab-palette-entry-details'
import type { Worktree } from '../../../../../../shared/worktree/types'

/** One workspace's entries in tab order; `seenTabIdentities` drops a tab an earlier entry already listed. */
export function buildWorktreeTabEntries(
  worktree: Worktree,
  options: BuildSearchableWorkspaceTabsOptions,
  scope: WorkspaceTabBuildScope,
  seenTabIdentities: Set<string>,
  entries: SearchableWorkspaceTab[]
): void {
  const {
    worktreeOrder,
    activeGroupIdByWorktree,
    groupsByWorktree,
    activeTabType,
    activeTabId,
    activeTabIdByWorktree,
    activeFileId,
    activeFileIdByWorktree,
    activeTabTypeByWorktree
  } = options
  const worktreeScope = createWorktreeTabScope(worktree, options, scope)
  const worktreeSortIndex =
    worktreeOrder.get(getPaletteWorktreeIdentity(worktree)) ??
    worktreeOrder.get(worktree.id) ??
    Number.MAX_SAFE_INTEGER
  const isCurrentWorktree = isPaletteCurrentWorktree(
    worktree,
    options.activeWorktreeId,
    options.activeWorkspaceExecutionHostId
  )
  const activeUnifiedTabId = getActiveUnifiedTabId({
    worktreeId: worktree.id,
    isCurrentWorktree,
    activeTabType,
    activeGroupIdByWorktree,
    groupsByWorktree
  })
  const groups = groupsByWorktree[worktree.id] ?? []
  const groupOrder = new Map(groups.map((group, index) => [group.id, index]))
  const tabOrder = new Map<string, number>()
  for (const group of groups) {
    group.tabOrder.forEach((tabId, index) => tabOrder.set(tabId, index))
  }

  const unifiedTabs = options.unifiedTabsByWorktree[worktree.id] ?? []
  const duplicateTabIds = findDuplicateIds(unifiedTabs)
  for (const rawTab of unifiedTabs) {
    if (
      duplicateTabIds.has(rawTab.id) ||
      !isWorkspaceTabContentType(rawTab.contentType) ||
      !isUnifiedTabOwnedByWorktree(rawTab, worktree, scope.ambiguousWorktreeIds)
    ) {
      continue
    }
    const tab = rawTab as Tab & { contentType: WorkspaceTabContentType }
    const tabIdentity = JSON.stringify([
      getUnifiedTabPaletteExecutionHostId(tab, worktree) ?? null,
      tab.id
    ])
    if (seenTabIdentities.has(tabIdentity)) {
      continue
    }
    const baseEntry = {
      tab,
      worktree,
      repoName: worktreeScope.repoName,
      worktreeSortIndex,
      groupSortIndex: groupOrder.get(tab.groupId) ?? Number.MAX_SAFE_INTEGER,
      tabSortIndex: tabOrder.get(tab.id) ?? tab.sortOrder,
      isCurrentTab: isCurrentWorkspaceTab({
        tab,
        isCurrentWorktree,
        activeTabType,
        activeTabId,
        activeTabIdByWorktree,
        activeFileId,
        activeFileIdByWorktree,
        activeTabTypeByWorktree,
        activeUnifiedTabId
      }),
      isCurrentWorktree
    }
    const details = describeTab(tab, tabIdentity, worktreeScope)
    if (!details) {
      continue
    }
    seenTabIdentities.add(tabIdentity)
    entries.push({ ...baseEntry, ...details })
  }
}

export function buildSearchableWorkspaceTabEntries(
  options: BuildSearchableWorkspaceTabsOptions,
  context?: WorkspaceTabPaletteBuildContext
): SearchableWorkspaceTab[] {
  const entries: SearchableWorkspaceTab[] = []
  const seenTabIdentities = new Set<string>()
  const scope = createWorkspaceTabBuildScope(options, context)
  for (const worktree of options.worktrees) {
    buildWorktreeTabEntries(worktree, options, scope, seenTabIdentities, entries)
  }
  return entries
}
