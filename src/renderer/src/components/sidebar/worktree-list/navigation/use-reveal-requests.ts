import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import { useConfirmationDialog } from '@/components/dismiss/confirmation/confirmation-dialog-context'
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
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import type { WorktreeGroupBy } from '../../../../../../shared/sidebar-list/row-types'
import type { HostSectionRow } from '../../../../../../shared/sidebar-list/hosts/host-section-rows'
import { hasRenderedSidebarRowKey } from '../listing/rendered-row-keys'
import { getKnownSidebarWorktreeById } from './folder-reveal'
import { readSidebarRevealTarget } from '../../sidebar-reveal-target-state'
import {
  useFilterHiddenProjectReveal,
  type FilterHiddenProjectSidebar
} from './filter-hidden-project-reveal'
import { readBotHiddenWorktreeIdentities } from '@/components/bots/workspaces/use-bot-listed-worktree-identities'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { runWithFinally } from '@/lib/run-with-finally'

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
export function useSidebarRevealRequests(
  args: FilterHiddenProjectSidebar & {
    groupBy: WorktreeGroupBy
    sectionRows: readonly HostSectionRow[]
    visibleFolderWorkspaces: readonly FolderWorkspace[]
    currentSidebarWorktreeId: string | null
    currentSidebarExecutionHostId: ExecutionHostId | null
    worktreeMap: Map<string, Worktree>
    folderWorkspaces: readonly FolderWorkspace[]
  }
): void {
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
    revealWorkspaceFilters
  } = args
  const { setGroupBy, revealSidebarRow, revealWorktreeInSidebar } = appStoreActions
  const pendingRevealSidebarRow = useAppStoreKey('pendingRevealSidebarRow')
  const confirm = useConfirmationDialog()
  const confirmFilteredReveal = useCallback(
    (title: string, description: string) =>
      confirm({
        initialFocus: 'confirm',
        title,
        description,
        confirmLabel: translate('sidebar.revealFiltered.confirm', 'Adjust & reveal'),
        cancelLabel: translate('sidebar.revealFiltered.cancel', 'Keep filters')
      }),
    [confirm]
  )
  const confirmationPending = useRef(false)
  const latestArgs = useRef(args)
  useLayoutEffect(() => {
    latestArgs.current = args
  })
  const offerHiddenProjectReveal = useFilterHiddenProjectReveal(
    latestArgs,
    confirmationPending,
    confirmFilteredReveal
  )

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
      if (isProjectHeaderTarget) {
        offerHiddenProjectReveal(pendingRevealSidebarRow)
        return
      }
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
    offerHiddenProjectReveal,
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
      if (!activeWorktree || activeWorktree.isArchived) {
        return
      }
      // Collapsed groups hide rows without excluding their workspaces from the filter results.
      if (
        (hasFilters || isHiddenByBotFilter(activeWorktree)) &&
        !workspacePassesFilters(activeWorktree, visibleWorktrees, visibleFolderWorkspaces)
      ) {
        if (confirmationPending.current) {
          return
        }
        confirmationPending.current = true
        const confirmed = await runWithFinally(
          () =>
            confirmFilteredReveal(
              translate('sidebar.revealFiltered.title', 'Reveal hidden workspace?'),
              translate(
                'sidebar.revealFiltered.description',
                'The active workspace is hidden in the sidebar. Revealing it will adjust only the filters hiding it.'
              )
            ),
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
          (latest.hasFilters || isHiddenByBotFilter(activeWorktree)) &&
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
      confirmFilteredReveal,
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
