import { useAppStoreFields } from '@/store/use-app-store-keys'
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
