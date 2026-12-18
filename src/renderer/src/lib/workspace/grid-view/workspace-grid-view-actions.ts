import { useAppStore } from '@/store'
import { isKnownGridViewWorkspace } from '@/store/slices/workspace-grid-view/workspace-grid-view'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import {
  activateAndRevealWorkspace,
  activateAndRevealWorkspaceWithOutcome
} from '../activation/worktree-activation'
import {
  isUnfocusedGridViewMember,
  resolveGridViewRowMembership
} from './workspace-grid-view-membership'

/** Activates a member on the host its cell shows; a host that no longer lists it falls back to the default owner. */
function activateGridViewMember(workspaceId: string, executionHostId: ExecutionHostId | undefined) {
  if (executionHostId) {
    const outcome = activateAndRevealWorkspaceWithOutcome(workspaceId, { executionHostId })
    if (!('refused' in outcome) || outcome.refused.reason !== 'workspace-missing') {
      return
    }
  }
  activateAndRevealWorkspace(workspaceId)
}

/** Adds a workspace and opens the grid view when the user is looking at a workspace outside it. */
export function addWorkspaceToGridViewAndShow(
  workspaceId: string,
  executionHostId?: ExecutionHostId
): void {
  const before = useAppStore.getState()
  // Another host's copy of the focused member: the cell switches only once that copy is active.
  const switchesFocusedCopy =
    before.activeWorktreeId === workspaceId &&
    resolveGridViewRowMembership(
      before.workspaceGridViewMemberIds,
      before.workspaceGridViewHostIdById,
      workspaceId,
      executionHostId
    ) === 'other-host-copy'
  before.addWorkspaceToGridView(workspaceId, executionHostId)
  const { workspaceGridViewMemberIds, activeWorktreeId } = useAppStore.getState()
  // Why: the grid view shows only while one of its members is active.
  if (
    switchesFocusedCopy ||
    !activeWorktreeId ||
    !workspaceGridViewMemberIds.includes(activeWorktreeId)
  ) {
    activateGridViewMember(workspaceId, executionHostId)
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
  // Read before removing: a grid view left with one member is cleared, hosts included.
  const nextFocusHostId = nextFocusId ? state.workspaceGridViewHostIdById[nextFocusId] : undefined
  state.removeWorkspaceFromGridView(workspaceId)
  if (nextFocusId) {
    activateGridViewMember(nextFocusId, nextFocusHostId)
  }
}

/** An unfocused grid view cell is not inert, so focusing into it would take workspace focus from the cell in use. */
export function mayTakeWorkspaceFocus(workspaceId: string | undefined): boolean {
  const { workspaceGridViewMemberIds, activeWorktreeId } = useAppStore.getState()
  return !isUnfocusedGridViewMember(workspaceGridViewMemberIds, activeWorktreeId, workspaceId)
}

export function focusWorkspaceGridViewMember(workspaceId: string): void {
  const { activeWorktreeId, workspaceGridViewHostIdById } = useAppStore.getState()
  if (activeWorktreeId !== workspaceId) {
    activateGridViewMember(workspaceId, workspaceGridViewHostIdById[workspaceId])
  }
}
