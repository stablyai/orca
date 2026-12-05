import { computeVisibleWorktrees } from './compute-visible-worktrees'

import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import {
  getVisibleWorkspaceHostIdSet,
  worktreeMatchesVisibleHost
} from './visible-worktree-host-scope'
import type { Worktree } from '../../../../../../shared/worktree/types'
import {
  buildWorktreeComparator,
  sortWorktreesSmart
} from '../../../../../../shared/sidebar-list/sorting/smart-sort'
import './visible-worktree-activity-inputs'
import { buildVisibleWorktreeOptionsFromState } from './visible-worktree-options-from-state'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { useAppStore } from '@/store'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { getIndexedAllWorktrees } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import { getIndexedRepoMap } from '@/store/repos/repository-catalog-index'
import { getSettingsFocusedExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import {
  readHiddenVmCheckouts,
  withoutHiddenVmWorktrees
} from '@/runtime/ephemeral-vm/vm-create-hidden-checkouts'
import {
  computeRenderedSidebarRows,
  computeRenderedSidebarWorktreeOrder,
  computeRenderedSidebarWorktrees
} from './rendered-sidebar-worktree-order'
import {
  getPinnedWorktreeDisplayPolicy,
  type PinnedWorktreeDisplayPolicy
} from '../../../../../../shared/sidebar-list/row-types'
import type { HostSectionRow } from '../../../../../../shared/sidebar-list/hosts/host-section-rows'
import { getFolderWorkspaceWorktree } from '../../../../../../shared/folder-workspaces/folder-workspace-worktree'
import { MAIN_WINDOW_KEY } from '../../../../../../shared/window-ownership/window-claims'
import { createHostScopedRepoOf } from '../../../../../../shared/sidebar-list/feed/sidebar-feed-index'
import {
  filterRowsForProjectWindow,
  scopeWorktreesForProjectWindow,
  type ProjectWindowScope
} from '../../../../../../shared/sidebar-list/project-window-scope'
import { applySidebarWindowMarkers } from '../../../../../../shared/sidebar-list/windows/sidebar-window-markers'
import {
  currentWindowBotClaim,
  currentWindowKey,
  currentWindowProjectScope,
  isBotWindow,
  isWorkspaceOwnedByThisWindow
} from '@/lib/workspace/ownership/window-ownership-client'
import { getWindowOwnershipIndex } from '@/lib/workspace/ownership/window-ownership-index'
import {
  selectSidebarFilterState,
  sidebarHasActiveFilters
} from '../controls/sidebar-filter-actions'
import { forEachRenderedWorkspaceRow } from '../navigation/worktree-sidebar-row-preference'

/** Publish rendered order for shortcut parity; [] means no visible rows, null means the list is unmounted. */
let _publishedVisibleIds: string[] | null = null
export type VisibleWorktreeShortcutTarget = {
  id: string
  executionHostId?: Worktree['hostId']
  lineageGroupKey?: string
  /** Present for collapsed popped-out project marker rows (W26); selecting focuses that window. */
  focusWindowKey?: string
}
let _publishedVisibleShortcutTargets: VisibleWorktreeShortcutTarget[] | null = null

export function setVisibleWorktreeIds(ids: string[] | null): void {
  _publishedVisibleIds = ids
}

export function setVisibleWorktreeShortcutTargets(
  targets: VisibleWorktreeShortcutTarget[] | null
): void {
  _publishedVisibleShortcutTargets = targets
}

export function getPublishedVisibleWorktreeShortcutTargets():
  | readonly VisibleWorktreeShortcutTarget[]
  | null {
  return _publishedVisibleShortcutTargets
}

/** The unmounted list's visible rows in sidebar sort order, ranked per host copy like the mounted list. */
function computeUnmountedVisibleWorktrees(projectWindowScope?: ProjectWindowScope): Worktree[] {
  if (projectWindowScope?.kind === 'pending') {
    return []
  }
  const state = useAppStore.getState()
  const allWorktrees = getIndexedAllWorktrees(selectWorktreesByRepo(state)).filter(
    (w) => !w.isArchived
  )

  const repoMap = getIndexedRepoMap(state.repos)

  let sortedKeys: string[]

  if (state.sortBy === 'smart') {
    sortedKeys = sortWorktreesSmart(
      allWorktrees,
      state.tabsByWorktree,
      repoMap,
      state.agentStatusByPaneKey,
      state.runtimePaneTitlesByTabId,
      state.ptyIdsByTabId,
      state.migrationUnsupportedByPtyId,
      state.terminalLayoutsByTabId
    ).map(getWorktreeHostIdentity)
  } else {
    // Non-smart comparators ignore attention; the required argument protects smart-mode callers.
    const sorted = [...allWorktrees].sort(
      buildWorktreeComparator(state.sortBy, repoMap, Date.now(), new Map())
    )
    sortedKeys = sorted.map(getWorktreeHostIdentity)
  }

  const visibleHostIds = getVisibleWorkspaceHostIdSet(state)
  const defaultHostId = getSettingsFocusedExecutionHostId(state.settings)
  const baseOptions = buildVisibleWorktreeOptionsFromState(state, readRuntimeStatuses(), repoMap)
  const visible = computeVisibleWorktrees(selectWorktreesByRepo(state), sortedKeys, {
    ...baseOptions,
    ...(projectWindowScope ? { filterRepoIds: [] } : {}),
    sortedByHostIdentity: true
  }).filter(
    (worktree) =>
      !worktree.isArchived &&
      (projectWindowScope !== undefined ||
        worktreeMatchesVisibleHost(worktree, visibleHostIds, repoMap, defaultHostId))
  )
  // The mounted lists hide a VM's checkout until its create finishes; digits must not reach it.
  const withoutHidden = withoutHiddenVmWorktrees(visible, readHiddenVmCheckouts())
  if (!projectWindowScope) {
    return withoutHidden
  }
  return scopeWorktreesForProjectWindow({
    scope: projectWindowScope,
    allWorktrees: withoutHidden,
    repoOf: createHostScopedRepoOf(state.repos, repoMap),
    defaultHostId
  }).scopedWorktrees
}

export function getVisibleWorktreeIds(): string[] {
  if (_publishedVisibleIds) {
    return _publishedVisibleIds
  }
  const projectScope = currentWindowProjectScope()
  // Grouping, pinning and main-worktree hoisting must also govern shortcut numbering.
  return computeRenderedSidebarWorktreeOrder(
    useAppStore.getState(),
    readRuntimeStatuses(),
    computeUnmountedVisibleWorktrees(projectScope)
  )
}

export function computeUnmountedSidebarRows(): HostSectionRow[] {
  const state = useAppStore.getState()
  if (isBotWindow()) {
    const botClaim = currentWindowBotClaim()
    if (!botClaim) {
      return []
    }
    const repoMap = getIndexedRepoMap(state.repos)
    const ownedWorktrees = getIndexedAllWorktrees(selectWorktreesByRepo(state)).filter(
      (worktree) =>
        !worktree.isArchived && isWorkspaceOwnedByThisWindow(worktree.id, worktree.hostId)
    )
    return ownedWorktrees.map((worktree) => ({
      type: 'item' as const,
      rowKey: getWorktreeHostIdentity(worktree),
      sectionKey: `bot:${botClaim.botId}`,
      worktree,
      repo: repoMap.get(worktree.repoId),
      depth: 0,
      groupDepth: 0,
      isLastLineageChild: false,
      lineageChildCount: 0
    }))
  }
  const projectScope = currentWindowProjectScope()
  if (projectScope?.kind === 'pending') {
    return []
  }
  const visibleWorktrees = computeUnmountedVisibleWorktrees(projectScope)
  const rawRows = computeRenderedSidebarRows(
    state,
    readRuntimeStatuses(),
    visibleWorktrees,
    projectScope
  )
  if (projectScope) {
    return filterRowsForProjectWindow(rawRows, projectScope)
  }
  const windowKind = window.api?.ownership?.windowKind
  // Workspace/tab windows have no sidebar, so W26 shortcuts act on main's order; main applies its own markers.
  const thisWindowKey =
    windowKind === 'workspace' || windowKind === 'tab' ? MAIN_WINDOW_KEY : currentWindowKey()
  return applySidebarWindowMarkers({
    rows: rawRows,
    visibleWorktrees,
    groupBy: state.groupBy,
    thisWindowKey,
    ownership: getWindowOwnershipIndex(),
    repoMap: getIndexedRepoMap(state.repos),
    repos: state.repos,
    collapsedGroups: state.collapsedGroups,
    hasFilters: sidebarHasActiveFilters(selectSidebarFilterState(state))
  })
}

export function buildShortcutTargetsFromRenderedRows(
  rows: readonly HostSectionRow[],
  pinnedDisplayPolicy: PinnedWorktreeDisplayPolicy
): VisibleWorktreeShortcutTarget[] {
  const targets: VisibleWorktreeShortcutTarget[] = []
  forEachRenderedWorkspaceRow(
    rows,
    pinnedDisplayPolicy,
    (row) => {
      targets.push({
        id: row.worktree.id,
        ...(row.worktree.hostId ? { executionHostId: row.worktree.hostId } : {}),
        ...(row.lineageGroupKey && row.lineageChildCount > 0
          ? { lineageGroupKey: row.lineageGroupKey }
          : {})
      })
    },
    (row) => {
      const worktree = getFolderWorkspaceWorktree(row.folderWorkspace)
      targets.push({
        id: worktree.id,
        ...(worktree.hostId ? { executionHostId: worktree.hostId } : {})
      })
    },
    (row) => {
      targets.push({
        id: row.key,
        focusWindowKey: row.windowKey
      })
    }
  )
  return targets
}

export function getVisibleWorktreeShortcutTargets(): VisibleWorktreeShortcutTarget[] {
  if (_publishedVisibleShortcutTargets) {
    return _publishedVisibleShortcutTargets
  }
  const state = useAppStore.getState()
  if (!_publishedVisibleIds) {
    return buildShortcutTargetsFromRenderedRows(
      computeUnmountedSidebarRows(),
      getPinnedWorktreeDisplayPolicy(state.settings)
    )
  }
  const visibleIds = _publishedVisibleIds
  const visibleIdRank = new Map(visibleIds.map((id, index) => [id, index]))
  const repoMap = getIndexedRepoMap(state.repos)
  const visibleHostIds = getVisibleWorkspaceHostIdSet(state)
  const defaultHostId = getSettingsFocusedExecutionHostId(state.settings)
  const worktrees = getIndexedAllWorktrees(selectWorktreesByRepo(state))
    .filter(
      (worktree) =>
        !worktree.isArchived &&
        visibleIdRank.has(worktree.id) &&
        worktreeMatchesVisibleHost(worktree, visibleHostIds, repoMap, defaultHostId)
    )
    .sort((a, b) => (visibleIdRank.get(a.id) ?? 0) - (visibleIdRank.get(b.id) ?? 0))
  return toShortcutTargets(computeRenderedSidebarWorktrees(state, readRuntimeStatuses(), worktrees))
}

function toShortcutTargets(worktrees: readonly Worktree[]): VisibleWorktreeShortcutTarget[] {
  return worktrees.map((worktree) => ({
    id: worktree.id,
    ...(worktree.hostId ? { executionHostId: worktree.hostId } : {})
  }))
}
