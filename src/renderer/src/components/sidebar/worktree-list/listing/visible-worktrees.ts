import { computeVisibleWorktrees, type VisibleWorktreeOptions } from './compute-visible-worktrees'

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
import { withWorkspaceActivityStamps } from '@/store/slices/worktrees/session/workspace-activity-stamps'
import { isRestoringWorktreeAwake } from './use-sleeping-sweep-retention'
import { getIndexedRepoMap } from '@/store/repos/repository-catalog-index'
import {
  readHiddenVmCheckouts,
  withoutHiddenVmWorktrees
} from '@/runtime/ephemeral-vm/vm-create-hidden-checkouts'
import { computeRenderedSidebarRows } from './rendered-sidebar-worktree-order'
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
  canHidePoppedOut,
  currentWindowBotClaims,
  currentWindowKey,
  currentWindowProjectScope,
  isBotWindow
} from '@/lib/workspace/ownership/window-ownership-client'
import { readBotListedWorktreeIdentities } from '@/components/bots/use-bot-listed-worktree-identities'
import { computeBotWindowUnmountedRows } from '@/components/bots/bot-window-shortcut-targets'
import { getWindowOwnershipIndex } from '@/lib/workspace/ownership/window-ownership-index'
import {
  getWindowSidebarFilters,
  selectSidebarFilterState,
  sidebarHasActiveFilters
} from '../controls/sidebar-filter-actions'
import { NO_HIDDEN_PROJECTS } from '../../../../../../shared/project/catalog/hidden-projects'
import { forEachRenderedWorkspaceRow } from '../navigation/worktree-sidebar-row-preference'

export type VisibleWorktreeShortcutTarget = {
  id: string
  executionHostId?: Worktree['hostId']
  lineageGroupKey?: string
  /** Present for collapsed popped-out project marker rows (W26); selecting focuses that window. */
  focusWindowKey?: string
}
/** Publish rendered order for shortcut parity; [] means no visible rows, null means the list is unmounted. */
let _publishedVisibleShortcutTargets: VisibleWorktreeShortcutTarget[] | null = null
let _worktreeViewportKeyboardHandlerCount = 0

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

export function registerWorktreeViewportKeyboardHandler(): () => void {
  _worktreeViewportKeyboardHandlerCount += 1
  return () => {
    _worktreeViewportKeyboardHandlerCount = Math.max(0, _worktreeViewportKeyboardHandlerCount - 1)
  }
}

export function hasWorktreeViewportKeyboardHandler(): boolean {
  return _worktreeViewportKeyboardHandlerCount > 0
}

/** The unmounted list's visible rows in sidebar sort order, ranked per host copy like the mounted list. */
function computeUnmountedVisibleWorktrees(
  state: ReturnType<typeof useAppStore.getState>,
  options: VisibleWorktreeOptions,
  projectWindowScope?: ProjectWindowScope
): Worktree[] {
  const allWorktrees = withWorkspaceActivityStamps(
    getIndexedAllWorktrees(selectWorktreesByRepo(state)).filter((w) => !w.isArchived),
    state
  )

  const { repoMap, defaultHostId } = options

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
  const visible = computeVisibleWorktrees(selectWorktreesByRepo(state), sortedKeys, {
    ...options,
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
    worktreeLineageById: options.worktreeLineageById,
    lineageParentIdentities: options.lineageParentIdentities,
    defaultHostId
  }).scopedWorktrees
}

export function computeUnmountedSidebarRows(): HostSectionRow[] {
  const state = useAppStore.getState()
  if (isBotWindow()) {
    const botClaims = currentWindowBotClaims()
    return botClaims.length > 0
      ? computeBotWindowUnmountedRows(state, readRuntimeStatuses(), botClaims)
      : []
  }
  const projectScope = currentWindowProjectScope()
  if (projectScope?.kind === 'pending') {
    return []
  }
  const windowKind = window.api?.ownership?.windowKind
  // Workspace/tab windows have no sidebar, so W26 shortcuts act on main's order; main applies its own markers.
  const thisWindowKey =
    windowKind === 'workspace' || windowKind === 'tab' ? MAIN_WINDOW_KEY : currentWindowKey()
  const actsAsMain = canHidePoppedOut({ effectiveWindowKey: thisWindowKey })
  const hidePoppedOut = state.hidePoppedOutWorkspaces === true && actsAsMain
  const ownership = getWindowOwnershipIndex()
  const statuses = readRuntimeStatuses()
  const repoMap = getIndexedRepoMap(state.repos)
  const isTab = projectScope?.kind === 'tab'
  const botListedWorktreeIdentities = isTab
    ? undefined
    : readBotListedWorktreeIdentities(state, statuses)
  const filters = getWindowSidebarFilters(selectSidebarFilterState(state), projectScope)
  const options = {
    ...buildVisibleWorktreeOptionsFromState(state, statuses, repoMap),
    ...filters,
    sleepingSweepExemptWorktreeIds:
      !filters.showSleepingWorkspaces && !state.workspaceSessionReady
        ? new Set(state.pendingReconnectWorktreeIds.filter(isRestoringWorktreeAwake))
        : undefined,
    hidePoppedOutWorkspaces: !projectScope && hidePoppedOut,
    botListedWorktreeIdentities,
    ...(isTab ? { hiddenProjects: NO_HIDDEN_PROJECTS } : {})
  }
  const visibleWorktrees = computeUnmountedVisibleWorktrees(state, options, projectScope)
  const rawRows = computeRenderedSidebarRows(state, statuses, visibleWorktrees, projectScope, {
    botListedWorktreeIdentities,
    pairedDeviceIdsByEnvironment: options.hideWorkspacesFromOtherDevices
      ? options.pairedDeviceIdsByEnvironment
      : undefined,
    hidePoppedOutWorkspaces: !projectScope && hidePoppedOut,
    windowOwnership: ownership,
    thisWindowKey
  })
  if (projectScope) {
    return filterRowsForProjectWindow(rawRows, projectScope)
  }
  return applySidebarWindowMarkers({
    rows: rawRows,
    visibleWorktrees,
    groupBy: state.groupBy,
    thisWindowKey,
    ownership,
    repoMap,
    repos: state.repos,
    collapsedGroups: state.collapsedGroups,
    hasFilters: sidebarHasActiveFilters(selectSidebarFilterState(state), {
      ignorePoppedOut: !actsAsMain
    }),
    hidePoppedOut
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
  return buildShortcutTargetsFromRenderedRows(
    computeUnmountedSidebarRows(),
    getPinnedWorktreeDisplayPolicy(useAppStore.getState().settings)
  )
}
