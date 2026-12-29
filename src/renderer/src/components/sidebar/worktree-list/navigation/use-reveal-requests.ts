import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { indexHiddenProjects } from '#shared/project/catalog/hidden-projects'
import type { SidebarProjectStatusFilter } from '#shared/sidebar-list/sidebar-feed-extras'
import { useConfirmationDialog } from '@/lib/confirmation/confirmation-dialog-context'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store/index'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { PendingSidebarWorktreeReveal } from '@/store/slices/ui/ui-slice-contract-core'
import {
  SCROLL_TO_CURRENT_WORKSPACE_REVEAL_REQUEST_EVENT,
  type ScrollToCurrentWorkspaceRevealRequestDetail
} from '@/lib/workspace/navigation/scroll-to-current-workspace-status'
import type { FolderWorkspace } from '../../../../../../shared/folder-workspaces/folder-workspace-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { Repo } from '#shared/repository/repo-types'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import { folderWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import type { WorktreeGroupBy } from '../../../../../../shared/sidebar-list/row-types'
import type { HostSectionRow } from '../../../../../../shared/sidebar-list/hosts/host-section-rows'
import { hasRenderedSidebarRowKey } from '../listing/rendered-row-keys'
import { getKnownSidebarWorktreeById } from './folder-reveal'
import { isPendingRevealOwnedOutsideProjects } from './pending-reveal-inputs'
import { readSidebarRevealTarget } from '../../sidebar-reveal-target-state'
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
  { visibleWorktrees, visibleFolderWorkspaces }: SidebarRevealArgs
): boolean {
  const identity = getWorktreeHostIdentity(worktree)
  return (
    visibleWorktrees.some((candidate) => getWorktreeHostIdentity(candidate) === identity) ||
    visibleFolderWorkspaces.some((workspace) => folderWorkspaceKey(workspace.id) === worktree.id)
  )
}

type SidebarRevealArgs = {
  projectStatus?: {
    request: PendingSidebarWorktreeReveal | null
    matches: SidebarProjectStatusFilter
    reveal: (worktree: Worktree, mode: 'temporary' | 'persist') => void
  }
  groupBy: WorktreeGroupBy
  defaultHostId: ExecutionHostId
  ignoreHiddenProjects?: boolean
  sectionRows: readonly HostSectionRow[]
  visibleWorktrees: readonly Worktree[]
  visibleFolderWorkspaces: readonly FolderWorkspace[]
  currentSidebarWorktreeId: string | null
  currentSidebarExecutionHostId: ExecutionHostId | null
  worktreeMap: Map<string, Worktree>
  worktrees: readonly Worktree[]
  folderWorkspaces: readonly FolderWorkspace[]
  hasFilters: boolean
  revealWorkspaceFilters: (worktree: Worktree) => void
  repos: readonly Repo[]
}

function revealTarget(
  args: SidebarRevealArgs,
  id: string,
  host: ExecutionHostId | null
): Worktree | null {
  const target = getKnownSidebarWorktreeById(
    id,
    args.worktreeMap,
    selectFolderWorkspaces(args),
    args.worktrees,
    host
  )
  if (!target || target.isArchived) {
    return null
  }
  if (
    !args.ignoreHiddenProjects &&
    indexHiddenProjects(args.repos, args.defaultHostId).isRowHidden(target)
  ) {
    return null
  }
  return target
}

function adjustRevealFilters(latest: SidebarRevealArgs, activeWorktree: Worktree): boolean {
  const { currentSidebarWorktreeId, currentSidebarExecutionHostId, projectStatus } = latest
  if (!currentSidebarWorktreeId) {
    return false
  }
  const target = revealTarget(latest, currentSidebarWorktreeId, currentSidebarExecutionHostId)
  if (!target || getWorktreeHostIdentity(target) !== getWorktreeHostIdentity(activeWorktree)) {
    return false
  }
  if (!workspacePassesFilters(target, latest)) {
    if (projectStatus && !projectStatus.matches(target)) {
      projectStatus.reveal(target, 'persist')
    }
    if (latest.hasFilters || isHiddenByBotFilter(target)) {
      latest.revealWorkspaceFilters(target)
    }
  }
  return true
}

function revealPendingProjectStatus(args: SidebarRevealArgs): void {
  const { projectStatus } = args
  const request = projectStatus?.request
  if (
    !request ||
    useAppStore.getState().pendingRevealWorktree !== request ||
    isPendingRevealOwnedOutsideProjects(request)
  ) {
    return
  }
  const host =
    request.executionHostId ??
    (request.worktreeId === args.currentSidebarWorktreeId
      ? args.currentSidebarExecutionHostId
      : null)
  const target = revealTarget(args, request.worktreeId, host)
  if (!target || projectStatus.matches(target) || workspacePassesFilters(target, args)) {
    return
  }
  // An empty list has no viewport to retire a request for a filtered row.
  if (request.clearSidebarFilters === false) {
    appStoreActions.clearPendingRevealWorktreeId(request)
    return
  }
  // Direct opens can reveal one row without changing the project's saved status choices.
  projectStatus.reveal(target, 'temporary')
}

// Adjust grouping and filters before scheduling the requested workspace’s viewport reveal.
export function useSidebarRevealRequests(args: SidebarRevealArgs): void {
  const {
    groupBy,
    sectionRows,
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
  const confirmationPending = useRef(false)
  const latestArgs = useRef(args)
  useLayoutEffect(() => {
    latestArgs.current = args
    revealPendingProjectStatus(args)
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
      const current = latestArgs.current
      const { currentSidebarWorktreeId, currentSidebarExecutionHostId, projectStatus } = current
      if (!currentSidebarWorktreeId) {
        return
      }
      // Bots rows, and what no section lists, are not this list's to reveal: no filter
      // dialog, no filter or group change, no pending reveal that could never land.
      if (readSidebarRevealTarget().section !== 'projects') {
        return
      }
      const activeWorktree = revealTarget(
        current,
        currentSidebarWorktreeId,
        currentSidebarExecutionHostId
      )
      if (!activeWorktree) {
        return
      }
      // Collapsed groups hide rows without excluding their workspaces from the filter results.
      if (
        (current.hasFilters ||
          projectStatus?.matches(activeWorktree) === false ||
          isHiddenByBotFilter(activeWorktree)) &&
        !workspacePassesFilters(activeWorktree, current)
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
          latest.currentSidebarExecutionHostId !== currentSidebarExecutionHostId ||
          !adjustRevealFilters(latest, activeWorktree)
        ) {
          return
        }
      }
      revealWorktreeInSidebar(currentSidebarWorktreeId, {
        behavior: 'smooth',
        highlight: true,
        unfoldSection: true,
        beginRename: (detail as { beginRename?: boolean } | undefined)?.beginRename === true,
        executionHostId: currentSidebarExecutionHostId ?? undefined
      })
    },
    [confirm, revealSidebarRow, revealWorktreeInSidebar]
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
