import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import { useConfirmationDialog } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store/index'
import {
  SCROLL_TO_CURRENT_WORKSPACE_REVEAL_REQUEST_EVENT,
  type ScrollToCurrentWorkspaceRevealRequestDetail
} from '@/lib/workspace/navigation/scroll-to-current-workspace-status'
import type { FolderWorkspace } from '../../../../../../shared/folder-workspaces/folder-workspace-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import type { WorktreeGroupBy } from '../../../../../../shared/sidebar-list/row-types'
import type { HostSectionRow } from '../../../../../../shared/sidebar-list/hosts/host-section-rows'
import { hasRenderedSidebarRowKey } from '../listing/rendered-row-keys'
import { getKnownSidebarWorktreeById } from './folder-reveal'
import { readSidebarRevealTarget } from '../../sidebar-reveal-target-state'
import { runWithFinally } from '@/lib/run-with-finally'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { ProjectGroupingModel } from '../../../../../../shared/sidebar-list/sections/project-section-grouping'
import { isRepoHiddenFromProjects } from '../../../../../../shared/project/catalog/hidden-projects'
import { getRepoIdsFromHeaderRowKey } from './reveal-ancestors'

const getAppStoreState = (): ReturnType<typeof useAppStore.getState> => useAppStore.getState()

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
  repoMap: Map<string, Repo>
  projectGrouping: ProjectGroupingModel
  worktrees: readonly Worktree[]
  folderWorkspaces: readonly FolderWorkspace[]
  hasFilters: boolean
  revealWorkspaceFilters: (worktree: Worktree) => void
}): void {
  const {
    groupBy,
    sectionRows,
    visibleWorktrees,
    visibleFolderWorkspaces,
    currentSidebarWorktreeId,
    currentSidebarExecutionHostId,
    worktreeMap,
    repoMap,
    projectGrouping,
    worktrees,
    folderWorkspaces,
    hasFilters,
    revealWorkspaceFilters
  } = args
  const { setGroupBy, revealSidebarRow, revealWorktreeInSidebar, clearPendingRevealSidebarRow } =
    getAppStoreState()
  const pendingRevealSidebarRow = useAppStore((s) => s.pendingRevealSidebarRow)
  const confirm = useConfirmationDialog()
  const confirmationPending = useRef(false)
  const approvedProjectReveal = useRef<typeof pendingRevealSidebarRow>(null)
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
    if (hasFilters && !hasRenderedSidebarRowKey(sectionRows, rowKey)) {
      if (isProjectHeaderTarget) {
        if (approvedProjectReveal.current === pendingRevealSidebarRow) {
          return
        }
        const repoIds = getRepoIdsFromHeaderRowKey(rowKey, repoMap, projectGrouping)
        // A workspace that already passes filters only needs its collapsed ancestors unfolded.
        if (
          repoIds.length === 0 ||
          visibleWorktrees.some((worktree) => repoIds.includes(worktree.repoId))
        ) {
          return
        }
        const worktree = worktrees.find(
          (candidate) =>
            !candidate.isArchived &&
            repoIds.includes(candidate.repoId) &&
            !isRepoHiddenFromProjects(repoMap.get(candidate.repoId))
        )
        if (!worktree) {
          return
        }
        // Stop the missing-row retries while the user decides whether to widen the filters.
        clearPendingRevealSidebarRow(pendingRevealSidebarRow)
        if (confirmationPending.current) {
          return
        }
        confirmationPending.current = true
        void runWithFinally(
          async () => {
            const confirmed = await confirm({
              initialFocus: 'confirm',
              title: translate('sidebar.revealFiltered.projectTitle', 'Reveal hidden project?'),
              description: translate(
                'sidebar.revealFiltered.projectDescription',
                'This project is hidden in the sidebar. Revealing it will adjust only the filters hiding it.'
              ),
              confirmLabel: translate('sidebar.revealFiltered.confirm', 'Adjust & reveal'),
              cancelLabel: translate('sidebar.revealFiltered.cancel', 'Keep filters')
            })
            const state = getAppStoreState()
            if (
              !confirmed ||
              state.sidebarBody !== 'workspaces' ||
              state.pendingRevealSidebarRow ||
              state.pendingRevealWorktree
            ) {
              return
            }
            revealWorkspaceFilters(worktree)
            revealSidebarRow(rowKey, {
              behavior: pendingRevealSidebarRow.behavior,
              highlight: pendingRevealSidebarRow.highlight === true
            })
            approvedProjectReveal.current = getAppStoreState().pendingRevealSidebarRow
          },
          () => {
            confirmationPending.current = false
          }
        )
        return
      }
      const target = getKnownSidebarWorktreeById(
        rowKey,
        worktreeMap,
        folderWorkspaces,
        worktrees,
        currentSidebarExecutionHostId
      )
      if (target) {
        revealWorkspaceFilters(target)
      }
    }
  }, [
    groupBy,
    hasFilters,
    currentSidebarExecutionHostId,
    folderWorkspaces,
    pendingRevealSidebarRow,
    clearPendingRevealSidebarRow,
    confirm,
    revealSidebarRow,
    sectionRows,
    setGroupBy,
    worktreeMap,
    repoMap,
    projectGrouping,
    visibleWorktrees,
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
      if (!activeWorktree || activeWorktree.isArchived) {
        return
      }
      // Collapsed groups hide rows without excluding their workspaces from the filter results.
      if (
        hasFilters &&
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
        if (
          latest.hasFilters &&
          !workspacePassesFilters(
            activeWorktree,
            latest.visibleWorktrees,
            latest.visibleFolderWorkspaces
          )
        ) {
          revealWorkspaceFilters(activeWorktree)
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
      currentSidebarWorktreeId,
      currentSidebarExecutionHostId,
      folderWorkspaces,
      revealSidebarRow,
      visibleWorktrees,
      visibleFolderWorkspaces,
      revealWorktreeInSidebar,
      worktreeMap,
      worktrees,
      revealWorkspaceFilters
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
