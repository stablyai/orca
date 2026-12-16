import { useCallback } from 'react'
import {
  canHidePoppedOut,
  isProjectWindow,
  isSingleWorkspaceWindow,
  isTabWindow
} from '@/lib/workspace/ownership/window-ownership-client'
import { getWorkspaceMarkerWindowKey } from '@/lib/workspace/ownership/window-ownership-index'
import { useAppStore } from '@/store'
import {
  selectSidebarFilterState,
  sidebarHasActiveFilters,
  sidebarWorkspaceRowFilters
} from '../controls/sidebar-filter-actions'
import { clearSidebarFiltersKeepingActiveRow } from '../controls/sleeping-workspaces-visibility'
import type { AppState } from '@/store/types'
import {
  readRuntimeStatuses,
  type RuntimeStatuses
} from '@/store/slices/runtime-status/views/runtime-status-owner'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import {
  activeWorkspaceRowFilterKeys,
  getWorkspaceStatusOnHost,
  type WorkspaceRowFilters
} from '../../../../../../shared/workspace-view/workspace-row-filters'
import { resolveVisibleWorkspaceHostIds } from '../../../../../../shared/workspace-view/workspace-host-visibility'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { parseWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import {
  getWorktreeExecutionHostId,
  getSettingsFocusedExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import {
  isAutomationGeneratedWorkspace,
  isCliCreatedWorkspace,
  isDefaultBranchWorkspace,
  isDetachedHeadWorkspace
} from '../../../../../../shared/worktree/visibility/workspace-kinds'
import { getFolderWorkspaceExecutionHostIdForRows } from '../../../../../../shared/sidebar-list/hosts/host-filtering'
import {
  getPairedDeviceIdsByEnvironment,
  isWorkspaceOwnedBySomeoneElse
} from '../../../../../../shared/workspace-view/workspace-creator-visibility'
import { getWorkspaceStatus } from '../../../../../../shared/workspace/status/workspace-statuses'
import { selectWorkspaceStatusesForHost } from '@/store/workspaces/status/host-workspace-status-columns'
import { createSleepingSweepHiddenCheck } from './sleeping-sweep-visibility'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { ORCA_SIDEBAR_INPUTS_IS_MAIN } from '../../../../../../shared/sidebar-list/feed/sidebar-inputs-switch'

// Mirrors WorktreeList's model choice: desktop windows list main's feed (plan-sidebar-feed-rows.ts).
const SIDEBAR_LISTS_MAIN_FEED = ORCA_SIDEBAR_INPUTS_IS_MAIN && !isPairedWebClientWindow()

export type SidebarWorktreeFilters = ReturnType<typeof useSidebarWorktreeFilters>

type RevealContext = {
  state: AppState
  statuses: RuntimeStatuses
  worktree: Worktree
  repo: Repo | undefined
  targetHostId: ExecutionHostId
}

/** Require every shared filter key to provide a reveal action so new filters cannot omit recovery. */
const REVEAL_WORKSPACE: Record<keyof WorkspaceRowFilters, (context: RevealContext) => void> = {
  filterRepoIds: ({ state, worktree }) => {
    if (!worktree.id.startsWith('folder:') && !state.filterRepoIds.includes(worktree.repoId)) {
      state.setFilterRepoIds([...state.filterRepoIds, worktree.repoId])
    }
  },
  visibleHostIds: ({ state, targetHostId }) => {
    const shown = resolveVisibleWorkspaceHostIds(
      state.visibleWorkspaceHostIds,
      state.workspaceHostScope
    )
    if (shown && !shown.includes(targetHostId)) {
      state.setVisibleWorkspaceHostIds([...shown, targetHostId])
    }
  },
  hideDefaultBranchWorkspace: ({ state, worktree, repo }) => {
    if (isDefaultBranchWorkspace(worktree, repo)) {
      state.setHideDefaultBranchWorkspace(false)
    }
  },
  hideAutomationGeneratedWorkspaces: ({ state, worktree }) => {
    if (isAutomationGeneratedWorkspace(worktree)) {
      state.setHideAutomationGeneratedWorkspaces(false)
    }
  },
  hideCliCreatedWorkspaces: ({ state, worktree }) => {
    if (isCliCreatedWorkspace(worktree)) {
      state.setHideCliCreatedWorkspaces(false)
    }
  },
  hideDetachedHeadWorkspaces: ({ state, worktree }) => {
    if (isDetachedHeadWorkspace(worktree)) {
      state.setHideDetachedHeadWorkspaces(false)
    }
  },
  hideWorkspacesFromOtherDevices: ({ state, statuses, worktree }) => {
    const pairedDeviceIds = getPairedDeviceIdsByEnvironment(state.runtimeEnvironments, statuses)
    if (isWorkspaceOwnedBySomeoneElse(worktree, pairedDeviceIds)) {
      state.setHideWorkspacesFromOtherDevices(false)
    }
  },
  hideSleepingWorkspaces: ({ state, worktree }) => {
    if (createSleepingSweepHiddenCheck(state)(worktree)) {
      state.setShowSleepingWorkspaces(true)
    }
  },
  hideWorkspacesByStatus: ({ state, worktree, repo, targetHostId }) => {
    // Resolve as the list hiding the row does: folders and main's feed keep a runtime row's own id.
    const status =
      parseWorkspaceKey(worktree.id)?.type === 'folder'
        ? getWorkspaceStatusOnHost(worktree, targetHostId, state.workspaceStatuses)
        : SIDEBAR_LISTS_MAIN_FEED
          ? getWorkspaceStatusOnHost(worktree, repo ? targetHostId : null, state.workspaceStatuses)
          : getWorkspaceStatus(worktree, selectWorkspaceStatusesForHost(state, worktree))
    if (state.hiddenWorkspaceStatusIds.includes(status)) {
      state.setHiddenWorkspaceStatusIds(
        state.hiddenWorkspaceStatusIds.filter((id) => id !== status)
      )
    }
  },
  // The chosen statuses only narrow while "Hide by status" is on, which reveals above.
  hiddenWorkspaceStatusIds: () => {},
  // Turning the exemption off only narrows; "Hide sleeping" above is what reveals.
  alwaysShowDefaultBranchWorkspace: () => {}
}

function getRevealTargetHostId(state: AppState, worktree: Worktree, repo: Repo | undefined) {
  const defaultHostId = getSettingsFocusedExecutionHostId(state.settings)
  const workspaceScope = parseWorkspaceKey(worktree.id)
  if (workspaceScope?.type === 'folder') {
    const folderWorkspace = selectFolderWorkspaces(state).find(
      (candidate) => candidate.id === workspaceScope.folderWorkspaceId
    )
    if (folderWorkspace) {
      return getFolderWorkspaceExecutionHostIdForRows({
        folderWorkspace,
        projectGroup: state.projectGroups.find(
          (candidate) => candidate.id === folderWorkspace.projectGroupId
        ),
        defaultHostId
      })
    }
  }
  return getWorktreeExecutionHostId(worktree, repo, defaultHostId)
}

export function useSidebarWorktreeFilters() {
  const tabWindow = isTabWindow()
  const projectScoped = isProjectWindow() || isSingleWorkspaceWindow()
  const ignorePoppedOut = !canHidePoppedOut()
  const filterState = useAppStore(selectSidebarFilterState)

  const revealWorkspaceFilters = useCallback(
    (worktree: Worktree) => {
      const state = useAppStore.getState()
      const repo = state.repos.find((candidate) => candidate.id === worktree.repoId)
      const targetHostId = getRevealTargetHostId(state, worktree, repo)
      const context = {
        state,
        statuses: readRuntimeStatuses(),
        worktree,
        repo,
        targetHostId
      }
      for (const key of activeWorkspaceRowFilterKeys(
        sidebarWorkspaceRowFilters(state, { ignoreProjectAndHost: projectScoped })
      )) {
        REVEAL_WORKSPACE[key](context)
      }
      if (
        !ignorePoppedOut &&
        state.hidePoppedOutWorkspaces &&
        getWorkspaceMarkerWindowKey(worktree.id, targetHostId) !== null
      ) {
        state.setHidePoppedOutWorkspaces(false)
      }
    },
    [ignorePoppedOut, projectScoped]
  )

  return {
    filterState,
    hasFilters: tabWindow
      ? false
      : sidebarHasActiveFilters(filterState, {
          ignoreProjectAndHost: projectScoped,
          ignorePoppedOut
        }),
    clearFilters: clearSidebarFiltersKeepingActiveRow,
    revealWorkspaceFilters
  }
}
