import {
  computeVisibleWorktrees,
  type VisibleWorktreeOptions
} from '@/lib/workspace/sidebar-visibility/compute-visible-worktrees'

import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import type { Worktree } from '../../../../../../shared/worktree/types'
import {
  buildWorktreeComparator,
  sortWorktreesSmart
} from '../../../../../../shared/sidebar-list/sorting/smart-sort'
import { buildVisibleWorktreeOptionsFromState } from '@/lib/workspace/sidebar-visibility/visible-worktree-options-from-state'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { useAppStore } from '@/store'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { getIndexedAllWorktrees } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import { withWorkspaceActivityStamps } from '@/store/slices/worktrees/session/workspace-activity-stamps'
import { isRestoringWorktreeAwake } from '@/lib/workspace/sidebar-visibility/use-sleeping-sweep-retention'
import { getIndexedRepoMap } from '@/store/repos/repository-catalog-index'
import {
  readHiddenVmCheckouts,
  withoutHiddenVmWorktrees
} from '@/runtime/ephemeral-vm/vm-create-hidden-checkouts'
import { listsThreadHomes, selectListedThreadHomes } from './no-project-rows'
import {
  computeRenderedSidebarRows,
  withUnmountedNoProjectRows
} from './rendered-sidebar-worktree-order'
import {
  getPinnedWorktreeDisplayPolicy,
  type PinnedWorktreeDisplayPolicy
} from '../../../../../../shared/sidebar-list/row-types'
import type { HostSectionRow } from '../../../../../../shared/sidebar-list/hosts/host-section-rows'
import { getFolderWorkspaceWorktree } from '../../../../../../shared/folder-workspaces/folder-workspace-worktree'
import { createHostScopedRepoOf } from '../../../../../../shared/sidebar-list/feed/sidebar-feed-index'
import {
  filterRowsForProjectWindow,
  scopeWorktreesForProjectWindow,
  shouldSkipBotHiddenFilter,
  type ProjectWindowScope
} from '../../../../../../shared/sidebar-list/project-window-scope'
import { applySidebarWindowMarkers } from '../../../../../../shared/sidebar-list/windows/sidebar-window-markers'
import {
  canHidePoppedOut,
  currentWindowBotClaims,
  currentWindowKey,
  currentWindowProjectScope,
  currentWindowWorkspaceClaims,
  isSecondarySidebarWindow
} from '@/lib/workspace/ownership/window-ownership-client'
import { readRelayedWslCopies } from '@/runtime/hosts/relayed-wsl-hosts/relayed-wsl-copies-in-use'
import { readBotHiddenWorktreeIdentities } from '@/components/bots/workspaces/use-bot-listed-worktree-identities'
import { computeBotWindowUnmountedRows } from '@/components/bots/hosts/bot-window-shortcut-targets'
import { getWindowOwnershipIndex } from '@/lib/workspace/ownership/window-ownership-index'
import {
  getWindowSidebarFilters,
  selectSidebarFilterState,
  sidebarHasActiveFilters
} from '@/lib/workspace/sidebar-visibility/sidebar-filter-actions'
import { getWorktreeExecutionHostId } from '#shared/execution-host/execution-host'
import { NO_HIDDEN_PROJECTS } from '../../../../../../shared/project/catalog/hidden-projects'
import { forEachRenderedWorkspaceRow } from '../navigation/worktree-sidebar-row-preference'

export type VisibleWorktreeShortcutTarget = {
  id: string
  executionHostId?: Worktree['hostId']
  /** Optional unique key when multiple targets share one workspace id (e.g. legacy shared Home tabs). */
  entryKey?: string
  /** True when this specific chat/tab entry is currently active within a shared workspace. */
  isActive?: boolean
  lineageGroupKey?: string
  /** Present for collapsed popped-out project marker rows; selecting focuses that window. */
  focusWindowKey?: string
  /** Present for thread rows, since several can share one workspace. */
  open?: () => void
}
/** Publish rendered order for shortcut parity; [] means no visible rows, null means the list is unmounted. */
let _publishedVisibleShortcutTargets: VisibleWorktreeShortcutTarget[] | null = null
let _publishedStandaloneChatShortcutTargets: VisibleWorktreeShortcutTarget[] | null = null
let _unmountedStandaloneChatShortcutTargetsReader: (() => VisibleWorktreeShortcutTarget[]) | null =
  null
let _worktreeViewportKeyboardHandlerCount = 0

function combineVisibleShortcutTargets(
  standaloneTargets: readonly VisibleWorktreeShortcutTarget[] | null,
  workspaceTargets: readonly VisibleWorktreeShortcutTarget[]
): VisibleWorktreeShortcutTarget[] {
  if (!standaloneTargets || standaloneTargets.length === 0) {
    return [...workspaceTargets]
  }
  return [...standaloneTargets, ...workspaceTargets]
}

export function setVisibleWorktreeShortcutTargets(
  targets: VisibleWorktreeShortcutTarget[] | null
): void {
  _publishedVisibleShortcutTargets = targets
}

export function setVisibleStandaloneChatShortcutTargets(
  targets: VisibleWorktreeShortcutTarget[] | null
): void {
  _publishedStandaloneChatShortcutTargets = targets
}

export function setUnmountedStandaloneChatShortcutTargetsReader(
  reader: (() => VisibleWorktreeShortcutTarget[]) | null
): void {
  _unmountedStandaloneChatShortcutTargetsReader = reader
}

export function getPublishedVisibleWorktreeShortcutTargets():
  | readonly VisibleWorktreeShortcutTarget[]
  | null {
  if (_publishedVisibleShortcutTargets === null) {
    return _publishedStandaloneChatShortcutTargets
  }
  return combineVisibleShortcutTargets(
    _publishedStandaloneChatShortcutTargets,
    _publishedVisibleShortcutTargets
  )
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

  // Host filtering precedes lineage injection so a folded parent stays the shortcut target.
  const visible = computeVisibleWorktrees(selectWorktreesByRepo(state), sortedKeys, {
    ...options,
    sortedByHostIdentity: true
  })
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

function computeUnmountedWorkspaceRows(
  state: ReturnType<typeof useAppStore.getState>,
  collapsedGroups?: Set<string>,
  onlyHeldHere = false
): HostSectionRow[] {
  const projectScope = currentWindowProjectScope()
  if (projectScope?.kind === 'pending') {
    return []
  }
  const thisWindowKey = projectScope?.windowKey ?? currentWindowKey()
  const actsAsMain = canHidePoppedOut({ effectiveWindowKey: thisWindowKey })
  const hidePoppedOut = (onlyHeldHere || state.hidePoppedOutWorkspaces === true) && actsAsMain
  const ownership = getWindowOwnershipIndex()
  const statuses = readRuntimeStatuses()
  const repoMap = getIndexedRepoMap(state.repos)
  const isTab = projectScope?.kind === 'tab'
  const skipBotHiddenFilter = shouldSkipBotHiddenFilter(projectScope)
  const botListedWorktreeIdentities = skipBotHiddenFilter
    ? undefined
    : readBotHiddenWorktreeIdentities(state, statuses)
  const filters = getWindowSidebarFilters(selectSidebarFilterState(state), projectScope)
  const hasFilters =
    !projectScope && sidebarHasActiveFilters(filters, { ignorePoppedOut: !actsAsMain })
  const options = {
    ...buildVisibleWorktreeOptionsFromState(state, statuses, repoMap),
    ...filters,
    hasFilters,
    windowOwnership: ownership,
    thisWindowKey,
    sleepingSweepExemptWorktreeIds:
      !filters.showSleepingWorkspaces && !state.workspaceSessionReady
        ? new Set(state.pendingReconnectWorktreeIds.filter(isRestoringWorktreeAwake))
        : undefined,
    hidePoppedOutWorkspaces: !projectScope && hidePoppedOut,
    botListedWorktreeIdentities,
    relayedWslCopies: projectScope ? undefined : readRelayedWslCopies(state, statuses),
    ...(isTab ? { hiddenProjects: NO_HIDDEN_PROJECTS } : {})
  }
  const visibleWorktrees = computeUnmountedVisibleWorktrees(state, options, projectScope)
  const rawRows = computeRenderedSidebarRows(
    state,
    statuses,
    visibleWorktrees,
    projectScope,
    options,
    collapsedGroups
  )
  const rows = projectScope
    ? filterRowsForProjectWindow(rawRows, projectScope)
    : applySidebarWindowMarkers({
        rows: rawRows,
        visibleWorktrees,
        groupBy: state.groupBy,
        thisWindowKey,
        ownership,
        repoMap,
        repos: state.repos,
        collapsedGroups: collapsedGroups ?? state.collapsedGroups,
        hasFilters,
        hidePoppedOut
      })
  const homes = listsThreadHomes(state.settings, projectScope)
    ? selectListedThreadHomes(state, {
        hideWorkspacesFromOtherDevices: options.hideWorkspacesFromOtherDevices,
        pairedDeviceIdsByEnvironment: options.pairedDeviceIdsByEnvironment,
        hidePoppedOutWorkspaces: hidePoppedOut,
        windowOwnership: ownership,
        thisWindowKey,
        relayedWslCopies: options.relayedWslCopies,
        projectWindowScope: projectScope
      })
    : []
  return withUnmountedNoProjectRows(
    state,
    statuses,
    rows,
    homes,
    collapsedGroups ?? state.collapsedGroups
  )
}

/** `onlyHeldHere` leaves out what main lists but other windows hold. */
export function computeUnmountedSidebarRows(
  collapsedGroups?: Set<string>,
  onlyHeldHere?: boolean
): HostSectionRow[] {
  const state = useAppStore.getState()
  if (isSecondarySidebarWindow()) {
    const botClaims = currentWindowBotClaims()
    const workspaceClaims = currentWindowWorkspaceClaims()
    if (botClaims.length > 0 && workspaceClaims.length === 0) {
      return computeBotWindowUnmountedRows(state, readRuntimeStatuses(), botClaims)
    }
    if (botClaims.length === 0 && workspaceClaims.length === 0) {
      return []
    }
    const botRows =
      botClaims.length > 0
        ? computeBotWindowUnmountedRows(state, readRuntimeStatuses(), botClaims)
        : []
    const workspaceRows = computeUnmountedWorkspaceRows(state, collapsedGroups)
    if (botRows.length === 0) {
      return workspaceRows
    }
    return state.sidebarProjectsFirst
      ? [...workspaceRows, ...botRows]
      : [...botRows, ...workspaceRows]
  }
  return computeUnmountedWorkspaceRows(state, collapsedGroups, onlyHeldHere)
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
      const executionHostId =
        row.worktree.hostId ??
        (row.repo ? getWorktreeExecutionHostId(row.worktree, row.repo) : undefined)
      targets.push({
        id: row.worktree.id,
        ...(executionHostId ? { executionHostId } : {}),
        ...(row.lineageGroupKey && row.lineageChildCount > 0
          ? { lineageGroupKey: row.lineageGroupKey }
          : {})
      })
    },
    (row) => {
      const worktree = getFolderWorkspaceWorktree(row.folderWorkspace)
      targets.push({
        id: worktree.id,
        ...(worktree.hostId ? { executionHostId: worktree.hostId } : {}),
        ...(row.lineageGroupKey ? { lineageGroupKey: row.lineageGroupKey } : {})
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
  if (_publishedVisibleShortcutTargets !== null) {
    return combineVisibleShortcutTargets(
      _publishedStandaloneChatShortcutTargets,
      _publishedVisibleShortcutTargets
    )
  }
  const workspaceTargets = buildShortcutTargetsFromRenderedRows(
    computeUnmountedSidebarRows(),
    getPinnedWorktreeDisplayPolicy(useAppStore.getState().settings)
  )
  const standaloneTargets =
    _publishedStandaloneChatShortcutTargets ??
    _unmountedStandaloneChatShortcutTargetsReader?.() ??
    []
  return combineVisibleShortcutTargets(standaloneTargets, workspaceTargets)
}
