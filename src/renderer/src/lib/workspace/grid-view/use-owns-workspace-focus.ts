import { useCallback } from 'react'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { mayTakeWorkspaceFocus } from './workspace-grid-view-actions'
import { isUnfocusedGridViewMember } from './workspace-grid-view-membership'

/** False while another grid view cell owns the keyboard; the workspace stays on screen but must not take focus. */
export function useOwnsWorkspaceFocus(workspaceId: string): boolean {
  return useAppStoreFields(
    ['activeWorktreeId', 'workspaceGridViewMemberIds'],
    (state) =>
      !isUnfocusedGridViewMember(
        state.workspaceGridViewMemberIds,
        state.activeWorktreeId,
        workspaceId
      )
  )
}

/**
 * Whether a page may claim pending focus: `canClaimFocus` re-runs effects when the cell gains the
 * keyboard, and `claimsFocusNow` reads ownership live, since the render value can lag a cell switch.
 */
export function useWorkspaceFocusClaim(
  workspaceId: string,
  isActive: boolean
): { canClaimFocus: boolean; claimsFocusNow: () => boolean } {
  const canClaimFocus = useOwnsWorkspaceFocus(workspaceId) && isActive
  const claimsFocusNow = useCallback(
    () => canClaimFocus && mayTakeWorkspaceFocus(workspaceId),
    [canClaimFocus, workspaceId]
  )
  return { canClaimFocus, claimsFocusNow }
}
