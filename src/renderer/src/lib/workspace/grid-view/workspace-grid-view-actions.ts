import { useAppStore } from '@/store'
import { isKnownGridViewWorkspace } from '@/store/slices/workspace-grid-view/workspace-grid-view'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { parseWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { activateAndRevealWorkspaceWithOutcome } from '../activation/worktree-activation'
import { getResolvedExecutionHostIdForWorktree } from '../ownership/resolved-worktree-execution-host'
import {
  isUnfocusedGridViewMember,
  resolveGridViewRowMembership
} from './workspace-grid-view-membership'

/**
 * Activates a member on the host its cell shows; a host that no longer lists it falls back to the
 * default owner. 'active' only once the member is the active workspace (a checkout still being
 * created "opens" its creation progress instead); 'routed' when another window owns it and was asked
 * to show it, a handoff already under way.
 */
function activateGridViewMember(
  workspaceId: string,
  executionHostId: ExecutionHostId | undefined,
  { fallBackToDefaultHost = true }: { fallBackToDefaultHost?: boolean } = {}
): 'active' | 'routed' | 'failed' {
  let outcome = executionHostId
    ? activateAndRevealWorkspaceWithOutcome(workspaceId, { executionHostId })
    : null
  const pinnedCopyMissing =
    outcome !== null && 'refused' in outcome && outcome.refused.reason === 'workspace-missing'
  if (!outcome || (pinnedCopyMissing && fallBackToDefaultHost)) {
    outcome = activateAndRevealWorkspaceWithOutcome(workspaceId)
  }
  if ('refused' in outcome) {
    return outcome.refused.reason === 'owned-by-other-window' ? 'routed' : 'failed'
  }
  return useAppStore.getState().activeWorktreeId === workspaceId ? 'active' : 'failed'
}

/** Adds a workspace and opens the grid view when the user is looking at a workspace outside it. */
export function addWorkspaceToGridViewAndShow(
  workspaceId: string,
  executionHostId?: ExecutionHostId
): void {
  const before = useAppStore.getState()
  const previousHostId = before.workspaceGridViewHostIdById[workspaceId]
  // Another host's copy of the focused member: the cell switches only once that copy is active.
  const switchesFocusedCopy =
    before.activeWorktreeId === workspaceId &&
    resolveGridViewRowMembership(
      before.workspaceGridViewMemberIds,
      before.workspaceGridViewHostIdById,
      workspaceId,
      executionHostId
    ) === 'other-host-copy'
  // A row without an explicit host still pins the copy it resolves to, so a later restart keeps it.
  before.addWorkspaceToGridView(
    workspaceId,
    executionHostId ?? getResolvedExecutionHostIdForWorktree(before, workspaceId) ?? undefined
  )
  // The member that was active keeps its host: the remembering effect only sees whoever is active
  // next, and the switch below can happen before it runs.
  const after = useAppStore.getState()
  if (before.activeWorktreeId && before.activeWorktreeId !== workspaceId) {
    const activeHostId = getResolvedExecutionHostIdForWorktree(after, before.activeWorktreeId)
    if (activeHostId) {
      after.rememberWorkspaceGridViewHost(before.activeWorktreeId, activeHostId)
    }
  }
  const { workspaceGridViewMemberIds, activeWorktreeId, activeView } = useAppStore.getState()
  // Why: the grid view shows only in the terminal view while one of its members is active.
  if (
    switchesFocusedCopy ||
    activeView !== 'terminal' ||
    !activeWorktreeId ||
    !workspaceGridViewMemberIds.includes(activeWorktreeId)
  ) {
    const opened = activateGridViewMember(workspaceId, executionHostId) === 'active'
    // A refused switch leaves the old copy focused, so its cell keeps the old host.
    if (!opened && switchesFocusedCopy && previousHostId) {
      useAppStore.getState().rememberWorkspaceGridViewHost(workspaceId, previousHostId)
    }
  }
}

/** Removes a workspace; when it held focus, focus moves to another member so the grid view stays put. */
export function removeWorkspaceFromGridViewKeepingFocus(workspaceId: string): void {
  const state = useAppStore.getState()
  // Why only resolvable members: activating a removed or still-reconnecting one fails, which would
  // leave focus on the workspace just taken out and hide the rest of the grid view.
  // Why a pin for folders: without one, the only resolvable copy may be another host's (STA-4343).
  const candidateIds =
    state.activeWorktreeId === workspaceId
      ? state.workspaceGridViewMemberIds.filter(
          (id) =>
            id !== workspaceId &&
            isKnownGridViewWorkspace(state, id) &&
            (parseWorkspaceKey(id)?.type !== 'folder' || state.workspaceGridViewHostIdById[id])
        )
      : []
  // Read before removing: a grid view left with one member is cleared, hosts included.
  const hostIdById = state.workspaceGridViewHostIdById
  state.removeWorkspaceFromGridView(workspaceId)
  // A known member can still refuse, e.g. a blocked folder path; the next one keeps the grid view up.
  // No default-host fallback: an automatic handoff must not pick another host's copy for the user.
  for (const candidateId of candidateIds) {
    // A member another window owns was asked to show itself; that handoff is already under way.
    const handoff = activateGridViewMember(candidateId, hostIdById[candidateId], {
      fallBackToDefaultHost: false
    })
    if (handoff !== 'failed') {
      return
    }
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
