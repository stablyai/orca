import type { Worktree } from '../../../../../shared/worktree/types'
import { useAppStore } from '@/store/index'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import {
  isAutomationGeneratedWorkspace,
  isCliCreatedWorkspace,
  isDetachedHeadWorkspace
} from '../../../../../shared/worktree/visibility/workspace-kinds'
import { revealRepoInProjectFilter } from '@/lib/workspace/sidebar-visibility/project-filter-reveal'
import { getIndexedRepoMap } from '@/store/repos/repository-catalog-index'
import { buildVisibleWorktreeOptionsFromState } from '@/lib/workspace/sidebar-visibility/visible-worktree-options-from-state'
import { selectSidebarShowingAgents } from '@/lib/activity-center-enabled'

type WorkspaceIdentity = Pick<Worktree, 'id' | 'hostId'>
type ActivityReveal = (
  state: ReturnType<typeof useAppStore.getState>,
  worktree: WorkspaceIdentity
) => void
let revealActivityFilteredWorkspace: ActivityReveal | undefined

/** The sidebar owns its activity projection, but activation can precede mounting its list. */
export function installActivityFilterReveal(reveal: ActivityReveal): () => void {
  revealActivityFilteredWorkspace = reveal
  return () => {
    if (revealActivityFilteredWorkspace === reveal) {
      revealActivityFilteredWorkspace = undefined
    }
  }
}

// Folder workspaces have no Git project or creation filters to lift.
export function liftActivityFilterHidingFolder(workspace: WorkspaceIdentity): void {
  const state = useAppStore.getState()
  if (!selectSidebarShowingAgents(state)) {
    revealActivityFilteredWorkspace?.(state, workspace)
  }
}

/** Hiding is no filter: opening such a workspace leaves the sidebar's filters and the project hidden. */
export function isWorktreeInHiddenProject(wt: Pick<Worktree, 'repoId' | 'hostId'>): boolean {
  const state = useAppStore.getState()
  // The sidebar's own hidden-project check, with its default host, so both agree on unstamped rows.
  return buildVisibleWorktreeOptionsFromState(
    state,
    readRuntimeStatuses(),
    getIndexedRepoMap(state.repos)
  ).hiddenProjects.isRowHidden(wt)
}

/** Lifts the workspace-list filters hiding an activated worktree; its reveal needs the card rendered, else it silently no-ops. */
export function liftSidebarFiltersHidingWorktree(wt: Worktree): void {
  const state = useAppStore.getState()
  // Not in the activity view: the reveal is skipped there, so lifting would only discard filters.
  if (selectSidebarShowingAgents(state)) {
    return
  }
  revealActivityFilteredWorkspace?.(state, wt)
  revealRepoInProjectFilter(state, wt.repoId)
  if (state.hideAutomationGeneratedWorkspaces && isAutomationGeneratedWorkspace(wt)) {
    state.setHideAutomationGeneratedWorkspaces(false)
  }
  if (state.hideCliCreatedWorkspaces && isCliCreatedWorkspace(wt)) {
    state.setHideCliCreatedWorkspaces(false)
  }
  if (state.hideDetachedHeadWorkspaces && isDetachedHeadWorkspace(wt)) {
    state.setHideDetachedHeadWorkspaces(false)
  }
}
