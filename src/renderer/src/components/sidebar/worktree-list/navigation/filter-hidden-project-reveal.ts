import { useCallback, useRef, type RefObject } from 'react'
import { translate } from '@/i18n/i18n'
import { runWithFinally } from '@/lib/run-with-finally'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import type { PendingSidebarRowReveal } from '@/store/slices/ui/ui-slice-contract-core'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import {
  buildProjectGroupingIndex,
  getProjectGroupingForRepo,
  type ProjectGroupingModel
} from '../../../../../../shared/sidebar-list/sections/project-grouping-index'
import { ALL_EXECUTION_HOSTS_SCOPE } from '../../../../../../shared/execution-host/execution-host'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import { isWorktreeRetiredByRemoval } from '../../../../../../shared/worktree/removal/removal-visibility'
import type { ProjectWindowScope } from '../../../../../../shared/sidebar-list/project-window-scope'
import {
  computeVisibleWorktrees,
  getStructurallyListedProjectWorktrees
} from '../listing/compute-visible-worktrees'
import { buildVisibleWorktreeOptionsFromState } from '../listing/visible-worktree-options-from-state'

type SidebarProjects = {
  repoMap: Map<string, Repo>
  projectGrouping: ProjectGroupingModel
  visibleWorktrees: readonly Worktree[]
  botListedWorktreeIdentities: ReadonlySet<string>
  worktrees: readonly Worktree[]
}

export type FilterHiddenProjectSidebar = SidebarProjects & {
  hasFilters: boolean
  projectWindowScope?: ProjectWindowScope
  revealWorkspaceFilters: (worktree: Worktree) => void
}

/** Prefer a workspace hidden only by project or host filters; fall back to a listable row. */
export function readFilterHiddenProjectRevealWorkspace(
  rowKey: string,
  sidebar: SidebarProjects
): Worktree | null {
  const { repoMap, projectGrouping, visibleWorktrees, worktrees, botListedWorktreeIdentities } =
    sidebar
  const projectIndex = buildProjectGroupingIndex(projectGrouping)
  const matchesHeader = (worktree: Worktree) =>
    getProjectGroupingForRepo(worktree.repoId, repoMap, projectIndex).key === rowKey
  if (visibleWorktrees.some(matchesHeader)) {
    return null
  }
  const state = useAppStore.getState()
  const opts = buildVisibleWorktreeOptionsFromState(state, readRuntimeStatuses(), repoMap)
  const eligible = getStructurallyListedProjectWorktrees(worktrees, {
    repoMap,
    botListedWorktreeIdentities
  }).filter(
    (candidate) =>
      !candidate.isArchived &&
      !isWorktreeRetiredByRemoval(candidate) &&
      matchesHeader(candidate) &&
      !opts.hiddenProjects.isRowHidden({ repoId: candidate.repoId, hostId: candidate.hostId })
  )
  if (eligible.length === 0) {
    return null
  }
  const scopeWidenedIdentities = new Set(
    computeVisibleWorktrees(selectWorktreesByRepo(state), [], {
      ...opts,
      filterRepoIds: [],
      workspaceHostScope: ALL_EXECUTION_HOSTS_SCOPE,
      visibleWorkspaceHostIds: null,
      injectLineageAncestors: false,
      botListedWorktreeIdentities
    }).map(getWorktreeHostIdentity)
  )
  return (
    eligible.find((candidate) => scopeWidenedIdentities.has(getWorktreeHostIdentity(candidate))) ??
    eligible[0]
  )
}

/** Handles a requested project header the sidebar does not show. When filters hide the project, the
 *  user chooses whether to widen them, instead of being told that it no longer exists. */
export function useFilterHiddenProjectReveal(
  sidebarRef: RefObject<FilterHiddenProjectSidebar>,
  confirmationPendingRef: RefObject<boolean>,
  confirmFilteredReveal: (title: string, description: string) => Promise<boolean>
): (request: PendingSidebarRowReveal) => void {
  const latestRequest = useRef<PendingSidebarRowReveal | null>(null)
  const approvedRequest = useRef<PendingSidebarRowReveal | null>(null)
  return useCallback(
    (request) => {
      const readHiddenWorkspace = (rowKey: string): Worktree | null => {
        const sidebar = sidebarRef.current
        // A window scoped to one project cannot list the others, whatever its filters are.
        return sidebar.hasFilters && !sidebar.projectWindowScope
          ? readFilterHiddenProjectRevealWorkspace(rowKey, sidebar)
          : null
      }
      if (approvedRequest.current === request) {
        return
      }
      if (confirmationPendingRef.current) {
        // The open dialog answers for this jump too. Left pending, it would be reported as missing.
        appStoreActions.clearPendingRevealSidebarRow(request)
        latestRequest.current = request
        return
      }
      if (!readHiddenWorkspace(request.rowKey)) {
        return
      }
      // Stop the missing-row retries while the user decides whether to widen the filters.
      appStoreActions.clearPendingRevealSidebarRow(request)
      latestRequest.current = request
      confirmationPendingRef.current = true
      void runWithFinally(
        async () => {
          const confirmed = await confirmFilteredReveal(
            translate('sidebar.revealFiltered.projectTitle', 'Reveal hidden project?'),
            translate(
              'sidebar.revealFiltered.projectDescription',
              'This project is hidden in the sidebar. Revealing it will adjust only the filters hiding it.'
            )
          )
          const state = useAppStore.getState()
          if (
            !confirmed ||
            state.sidebarBody !== 'workspaces' ||
            state.pendingRevealSidebarRow ||
            state.pendingRevealWorktree
          ) {
            return
          }
          // The target, filters or workspaces may have changed while the dialog was open.
          const { rowKey, behavior, highlight } = latestRequest.current ?? request
          const hiddenWorkspace = readHiddenWorkspace(rowKey)
          if (hiddenWorkspace) {
            sidebarRef.current.revealWorkspaceFilters(hiddenWorkspace)
          }
          appStoreActions.revealSidebarRow(rowKey, { behavior, highlight: highlight === true })
          approvedRequest.current = useAppStore.getState().pendingRevealSidebarRow
        },
        () => {
          confirmationPendingRef.current = false
        }
      )
    },
    [confirmFilteredReveal, confirmationPendingRef, sidebarRef]
  )
}
