import { useCallback } from 'react'
import { getWorkspaceMarkerWindowKey } from '@/lib/workspace/ownership/window-ownership-index'
import { useAppStore } from '@/store'
import { revealHostInHostFilter } from '../controls/host-filter-reveal'
import { revealRepoInProjectFilter } from '@/lib/workspace/sidebar-visibility/project-filter-reveal'
import { sidebarWorkspaceRowFilters } from '@/lib/workspace/sidebar-visibility/sidebar-filter-actions'
import { useSidebarListFilters } from './use-sidebar-list-filters'
import type { AppState } from '@/store/types'
import {
  readRuntimeStatuses,
  type RuntimeStatuses
} from '@/store/slices/runtime-status/views/runtime-status-owner'
import { isThreadHomeWorktree } from '#shared/folder-workspaces/thread-home-worktree'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import {
  activeWorkspaceRowFilterKeys,
  type WorkspaceRowFilters
} from '../../../../../../shared/workspace-view/workspace-row-filters'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { FolderWorkspace } from '../../../../../../shared/folder-workspaces/folder-workspace-types'
import {
  getFolderWorkspaceHostIdentity,
  getFolderWorkspaceWorktreeHostId,
  projectGroupIdFromRepoId
} from '../../../../../../shared/folder-workspaces/folder-workspace-worktree'
import { indexHiddenProjects } from '../../../../../../shared/project/catalog/hidden-projects'
import { resolveFolderFilterRepoIdsForReveal } from '../../../../../../shared/sidebar-list/folders/folder-workspace-project-filter'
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
import { createSleepingSweepHiddenCheck } from '@/lib/workspace/sidebar-visibility/sleeping-sweep-visibility'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { readBotHiddenWorktreeIdentities } from '@/components/bots/workspaces/use-bot-listed-worktree-identities'
import {
  findSoleHostCopy,
  getWorktreeHostIdentity
} from '../../../../../../shared/worktree/host-qualified-identity'

export type SidebarWorktreeFilters = ReturnType<typeof useSidebarWorktreeFilters>

type RevealContext = {
  state: AppState
  statuses: RuntimeStatuses
  worktree: Worktree
  repo: Repo | undefined
  folderWorkspace: FolderWorkspace | undefined
  targetHostId: ExecutionHostId
  defaultHostId: ExecutionHostId
}

/** Require every shared filter key to provide a reveal action so new filters cannot omit recovery. */
const REVEAL_WORKSPACE: Record<keyof WorkspaceRowFilters, (context: RevealContext) => void> = {
  filterRepoIds: ({ state, worktree, folderWorkspace, targetHostId, defaultHostId }) => {
    if (state.settings?.experimentalUnifiedSidebar === true && isThreadHomeWorktree(worktree)) {
      // Any project filter leaves out threads without a project.
      state.setFilterRepoIds([])
      return
    }
    const scope = parseWorkspaceKey(worktree.id)
    if (scope?.type === 'folder') {
      const projectGroupId =
        folderWorkspace?.projectGroupId ?? projectGroupIdFromRepoId(worktree.repoId)
      const nextFilterRepoIds = resolveFolderFilterRepoIdsForReveal({
        projectGroupId,
        filterRepoIds: state.filterRepoIds,
        repos: state.repos,
        projectGroups: state.projectGroups,
        hiddenProjects: indexHiddenProjects(state.repos, defaultHostId),
        targetHostId
      })
      if (nextFilterRepoIds) {
        state.setFilterRepoIds(nextFilterRepoIds)
      }
      return
    }
    revealRepoInProjectFilter(state, worktree.repoId)
  },
  visibleHostIds: ({ state, targetHostId }) => revealHostInHostFilter(state, targetHostId),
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
  // Turning the exemption off only narrows; "Hide sleeping" above is what reveals.
  alwaysShowDefaultBranchWorkspace: () => {}
}

function findRevealFolderWorkspace(
  state: AppState,
  worktree: Worktree
): FolderWorkspace | undefined {
  const scope = parseWorkspaceKey(worktree.id)
  if (scope?.type !== 'folder') {
    return undefined
  }
  const matches = selectFolderWorkspaces(state).filter(
    (candidate) => candidate.id === scope.folderWorkspaceId
  )
  if (!worktree.hostId) {
    return findSoleHostCopy(matches, getFolderWorkspaceWorktreeHostId)
  }
  const targetIdentity = getWorktreeHostIdentity(worktree)
  return matches.find((candidate) => getFolderWorkspaceHostIdentity(candidate) === targetIdentity)
}

function getRevealTargetHostId(
  state: AppState,
  worktree: Worktree,
  repo: Repo | undefined,
  folderWorkspace: FolderWorkspace | undefined,
  defaultHostId: ExecutionHostId
) {
  if (folderWorkspace) {
    return getFolderWorkspaceExecutionHostIdForRows({
      folderWorkspace,
      projectGroup: state.projectGroups.find(
        (candidate) => candidate.id === folderWorkspace.projectGroupId
      ),
      defaultHostId
    })
  }
  return getWorktreeExecutionHostId(worktree, repo, defaultHostId)
}

export function useSidebarWorktreeFilters() {
  const { filterState, hasFilters, clearFilters, projectScoped, ignorePoppedOut } =
    useSidebarListFilters()
  const revealWorkspaceFilters = useCallback(
    (worktree: Worktree) => {
      const state = useAppStore.getState()
      const defaultHostId = getSettingsFocusedExecutionHostId(state.settings)
      const repo = state.repos.find((candidate) => candidate.id === worktree.repoId)
      const folderWorkspace = findRevealFolderWorkspace(state, worktree)
      const targetHostId = getRevealTargetHostId(
        state,
        worktree,
        repo,
        folderWorkspace,
        defaultHostId
      )
      const context = {
        state,
        statuses: readRuntimeStatuses(),
        worktree,
        repo,
        folderWorkspace,
        targetHostId,
        defaultHostId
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
      if (
        state.hideBotCreatedWorkspaces &&
        readBotHiddenWorktreeIdentities(state, context.statuses).has(
          getWorktreeHostIdentity(worktree)
        )
      ) {
        state.setHideBotCreatedWorkspaces(false)
      }
    },
    [ignorePoppedOut, projectScoped]
  )

  return { filterState, hasFilters, clearFilters, revealWorkspaceFilters }
}
