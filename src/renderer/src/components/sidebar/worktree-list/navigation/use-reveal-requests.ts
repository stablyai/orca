import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import { getSettingsFocusedExecutionHostId } from '#shared/execution-host/execution-host'
import { indexHiddenProjects } from '#shared/project/catalog/hidden-projects'
import type { SidebarProjectStatusFilter } from '#shared/sidebar-list/sidebar-feed-extras'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store/index'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  SCROLL_TO_CURRENT_WORKSPACE_REVEAL_REQUEST_EVENT,
  type ScrollToCurrentWorkspaceRevealRequestDetail
} from '@/lib/workspace/navigation/scroll-to-current-workspace-status'
import type { FolderWorkspace } from '../../../../../../shared/folder-workspaces/folder-workspace-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { Repo } from '#shared/repository/repo-types'
import type { ProjectGroupingModel } from '#shared/sidebar-list/sections/project-section-grouping'
import type { WorkspaceStatusDefinition } from '#shared/worktree/types'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import type { WorktreeGroupBy } from '../../../../../../shared/sidebar-list/row-types'
import type { HostSectionRow } from '../../../../../../shared/sidebar-list/hosts/host-section-rows'
import { hasRenderedSidebarRowKey } from '../listing/rendered-row-keys'
import { getKnownSidebarWorktreeById } from './folder-reveal'
import { readSidebarRevealTarget } from '../../sidebar-reveal-target-state'
import { readBotHiddenWorktreeIdentities } from '@/components/bots/workspaces/use-bot-listed-worktree-identities'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { runWithFinally } from '@/lib/run-with-finally'
import { setProjectStatusVisibility } from '../listing/project-status-preferences'
import {
  buildProjectGroupingIndex,
  getProjectGroupingForRepo
} from '#shared/sidebar-list/sections/project-section-grouping'
import { getWorkspaceStatus } from '#shared/workspace/status/workspace-statuses'

function isHiddenProject(worktree: Worktree): boolean {
  const { repos, settings } = useAppStore.getState()
  return indexHiddenProjects(repos, getSettingsFocusedExecutionHostId(settings)).isRowHidden(
    worktree
  )
}

function isHiddenByBotFilter(worktree: Worktree): boolean {
  return readBotHiddenWorktreeIdentities(useAppStore.getState(), readRuntimeStatuses()).has(
    getWorktreeHostIdentity(worktree)
  )
}

function workspacePassesFilters(
  worktree: Worktree,
  worktrees: readonly Worktree[],
  folderWorkspaces: readonly FolderWorkspace[]
): boolean {
  const identity = getWorktreeHostIdentity(worktree)
  return (
    worktrees.some((candidate) => getWorktreeHostIdentity(candidate) === identity) ||
    folderWorkspaces.some((workspace) => folderWorkspaceKey(workspace.id) === worktree.id)
  )
}

// Adjust grouping and filters before scheduling the requested workspace’s viewport reveal.
export function useSidebarRevealRequests(args: {
  groupBy: WorktreeGroupBy
  sectionRows: readonly HostSectionRow[]
  visibleWorktrees: readonly Worktree[]
  visibleFolderWorkspaces: readonly FolderWorkspace[]
  currentSidebarWorktreeId: string | null
  currentSidebarExecutionHostId: ExecutionHostId | null
  worktreeMap: Map<string, Worktree>
  worktrees: readonly Worktree[]
  folderWorkspaces: readonly FolderWorkspace[]
  hasFilters: boolean
  projectStatusFilter?: SidebarProjectStatusFilter
  revealProjectStatus: (worktree: Worktree) => void
  revealWorkspaceFilters: (worktree: Worktree) => void
  repos: readonly Repo[]
  projectGrouping: ProjectGroupingModel
  workspaceStatuses: readonly WorkspaceStatusDefinition[]
}): void {
  const {
    groupBy,
    sectionRows,
    visibleWorktrees,
    visibleFolderWorkspaces,
    currentSidebarWorktreeId,
    currentSidebarExecutionHostId,
    worktreeMap,
    worktrees,
    folderWorkspaces,
    hasFilters,
    projectStatusFilter,
    revealWorkspaceFilters,
    repos,
    projectGrouping,
    workspaceStatuses
  } = args
  const { setGroupBy, revealSidebarRow, revealWorktreeInSidebar } = appStoreActions
  const pendingRevealSidebarRow = useAppStoreKey('pendingRevealSidebarRow')
  const confirm = useConfirmationDialog()
  const confirmationPending = useRef(false)
  const latestArgs = useRef(args)
  useLayoutEffect(() => {
    latestArgs.current = args
  })

  useEffect(() => {
    if (
      !pendingRevealSidebarRow ||
      useAppStore.getState().pendingRevealSidebarRow !== pendingRevealSidebarRow
    ) {
      return
    }
    const rowKey = pendingRevealSidebarRow.rowKey
    const isProjectHeaderTarget =
      rowKey.startsWith('project-group:') ||
      rowKey.startsWith('project:') ||
      rowKey.startsWith('repo:')
    if (isProjectHeaderTarget && groupBy !== 'repo') {
      setGroupBy('repo')
      return
    }
    if (!hasRenderedSidebarRowKey(sectionRows, rowKey)) {
      const target = getKnownSidebarWorktreeById(
        rowKey,
        worktreeMap,
        folderWorkspaces,
        worktrees,
        currentSidebarExecutionHostId
      )
      if (target && (hasFilters || isHiddenByBotFilter(target))) {
        revealWorkspaceFilters(target)
      }
    }
  }, [
    groupBy,
    hasFilters,
    currentSidebarExecutionHostId,
    folderWorkspaces,
    pendingRevealSidebarRow,
    sectionRows,
    setGroupBy,
    worktreeMap,
    worktrees,
    revealWorkspaceFilters
  ])

  const handleRevealCurrentWorkspaceRequest = useCallback(
    async (event: Event) => {
      const detail =
        event instanceof CustomEvent
          ? (event.detail as ScrollToCurrentWorkspaceRevealRequestDetail | undefined)
          : undefined
      if (detail?.target?.type === 'sidebar-row') {
        const sidebarDetail = detail as Extract<
          ScrollToCurrentWorkspaceRevealRequestDetail,
          { target: { type: 'sidebar-row' } }
        >
        revealSidebarRow(detail.target.rowKey, {
          behavior: 'smooth',
          highlight: sidebarDetail.highlight !== false
        })
        return
      }
      if (!currentSidebarWorktreeId) {
        return
      }
      // Bots rows, and what no section lists, are not this list's to reveal: no filter
      // dialog, no filter or group change, no pending reveal that could never land.
      if (readSidebarRevealTarget().section !== 'projects') {
        return
      }
      const activeWorktree = getKnownSidebarWorktreeById(
        currentSidebarWorktreeId,
        worktreeMap,
        folderWorkspaces,
        worktrees,
        currentSidebarExecutionHostId
      )
      if (!activeWorktree || activeWorktree.isArchived || isHiddenProject(activeWorktree)) {
        return
      }
      // Collapsed groups hide rows without excluding their workspaces from the filter results.
      if (
        (hasFilters ||
          projectStatusFilter?.(activeWorktree) === false ||
          isHiddenByBotFilter(activeWorktree)) &&
        !workspacePassesFilters(activeWorktree, visibleWorktrees, visibleFolderWorkspaces)
      ) {
        if (confirmationPending.current) {
          return
        }
        confirmationPending.current = true
        const confirmed = await runWithFinally(
          () =>
            confirm({
              initialFocus: 'confirm',
              title: translate('sidebar.revealFiltered.title', 'Reveal hidden workspace?'),
              description: translate(
                'sidebar.revealFiltered.description',
                'The active workspace is hidden in the sidebar. Revealing it will adjust only the filters hiding it.'
              ),
              confirmLabel: translate('sidebar.revealFiltered.confirm', 'Adjust & reveal'),
              cancelLabel: translate('sidebar.revealFiltered.cancel', 'Keep filters')
            }),
          () => {
            confirmationPending.current = false
          }
        )
        const latest = latestArgs.current
        // A workspace switch while the dialog is open must not clear filters for a stale target.
        if (
          !confirmed ||
          latest.currentSidebarWorktreeId !== currentSidebarWorktreeId ||
          latest.currentSidebarExecutionHostId !== currentSidebarExecutionHostId
        ) {
          return
        }
        const target = getKnownSidebarWorktreeById(
          currentSidebarWorktreeId,
          latest.worktreeMap,
          latest.folderWorkspaces,
          latest.worktrees,
          currentSidebarExecutionHostId
        )
        if (
          !target ||
          target.isArchived ||
          isHiddenProject(target) ||
          getWorktreeHostIdentity(target) !== getWorktreeHostIdentity(activeWorktree)
        ) {
          return
        }
        if (
          !workspacePassesFilters(target, latest.visibleWorktrees, latest.visibleFolderWorkspaces)
        ) {
          if (latest.projectStatusFilter?.(target) === false) {
            // Clear the project status preference so the worktree stays revealed.
            const repoMap = new Map(repos.map((r) => [r.id, r]))
            const projectIndex = buildProjectGroupingIndex(projectGrouping)
            const projectKey = getProjectGroupingForRepo(target.repoId, repoMap, projectIndex).key
            const statusId = getWorkspaceStatus(target, workspaceStatuses)
            if (statusId) {
              setProjectStatusVisibility(projectKey, { id: statusId, visible: true })
            }
            latest.revealProjectStatus(target)
          } else if (!latest.projectStatusFilter && latest.groupBy !== 'repo') {
            // Status preference may hide the row in non-Project grouping; switch to reveal.
            setGroupBy('repo')
            return
          }
          if (latest.hasFilters || isHiddenByBotFilter(target)) {
            latest.revealWorkspaceFilters(target)
          }
        }
      }
      revealWorktreeInSidebar(currentSidebarWorktreeId, {
        behavior: 'smooth',
        highlight: true,
        beginRename: (detail as { beginRename?: boolean } | undefined)?.beginRename === true,
        executionHostId: currentSidebarExecutionHostId ?? undefined
      })
    },
    [
      confirm,
      hasFilters,
      projectStatusFilter,
      currentSidebarWorktreeId,
      currentSidebarExecutionHostId,
      folderWorkspaces,
      revealSidebarRow,
      setGroupBy,
      visibleWorktrees,
      visibleFolderWorkspaces,
      revealWorktreeInSidebar,
      worktreeMap,
      worktrees
    ]
  )

  useEffect(() => {
    window.addEventListener(
      SCROLL_TO_CURRENT_WORKSPACE_REVEAL_REQUEST_EVENT,
      handleRevealCurrentWorkspaceRequest
    )
    return () => {
      window.removeEventListener(
        SCROLL_TO_CURRENT_WORKSPACE_REVEAL_REQUEST_EVENT,
        handleRevealCurrentWorkspaceRequest
      )
    }
  }, [handleRevealCurrentWorkspaceRequest])
}
