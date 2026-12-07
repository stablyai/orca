import { useAppStore } from '@/store'
import { isKnownGridViewWorkspace } from '@/store/slices/workspace-grid-view/workspace-grid-view'
import { activateAndRevealWorkspace } from '../activation/worktree-activation'
import { isUnfocusedGridViewMember } from './workspace-grid-view-membership'

/** Adds a workspace and opens the grid view when the user is looking at a workspace outside it. */
export function addWorkspaceToGridViewAndShow(workspaceId: string): void {
  useAppStore.getState().addWorkspaceToGridView(workspaceId)
  const { workspaceGridViewMemberIds, activeWorktreeId } = useAppStore.getState()
  // Why: the grid view shows only while one of its members is active.
  if (!activeWorktreeId || !workspaceGridViewMemberIds.includes(activeWorktreeId)) {
    activateAndRevealWorkspace(workspaceId)
  }
}

/** Removes a workspace; when it held focus, focus moves to another member so the grid view stays put. */
export function removeWorkspaceFromGridViewKeepingFocus(workspaceId: string): void {
  const state = useAppStore.getState()
  // Why only resolvable members: activating a removed or still-reconnecting one fails, which would
  // leave focus on the workspace just taken out and hide the rest of the grid view.
  const nextFocusId =
    state.activeWorktreeId === workspaceId
      ? (state.workspaceGridViewMemberIds.find(
          (id) => id !== workspaceId && isKnownGridViewWorkspace(state, id)
        ) ?? null)
      : null
  state.removeWorkspaceFromGridView(workspaceId)
  if (nextFocusId) {
    activateAndRevealWorkspace(nextFocusId)
  }
}

/** An unfocused grid view cell is not inert, so focusing into it would take workspace focus from the cell in use. */
export function mayTakeWorkspaceFocus(workspaceId: string | undefined): boolean {
  const { workspaceGridViewMemberIds, activeWorktreeId } = useAppStore.getState()
  return !isUnfocusedGridViewMember(workspaceGridViewMemberIds, activeWorktreeId, workspaceId)
}

export function focusWorkspaceGridViewMember(workspaceId: string): void {
  if (useAppStore.getState().activeWorktreeId !== workspaceId) {
    activateAndRevealWorkspace(workspaceId)
  }
}
