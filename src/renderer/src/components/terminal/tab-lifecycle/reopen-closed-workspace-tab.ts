import { historyEntryWorkspaceId } from '@/store/slices/ui/workspace-navigation-history'
import { useAppStore } from '@/store'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { runtimeEnvironmentIdForWorkspaceOwner } from '@/lib/workspace/ownership/resolve-owner'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'

export function reopenClosedWorkspaceTab(activeWorktreeId: string | null): void {
  const state = useAppStore.getState()
  // Closing the last tab lands on welcome without discarding the workspace navigation entry.
  const previous = state.worktreeNavHistory[state.worktreeNavHistoryIndex]
  const worktreeId =
    activeWorktreeId ?? (previous !== undefined ? historyEntryWorkspaceId(previous) : null)
  if (!worktreeId) {
    return
  }
  const reveal = (): void => {
    if (!activeWorktreeId) {
      // Same activation as history replay: entries may be folder workspace keys, and this is a user open.
      activateAndRevealWorkspace(worktreeId, { navigationIntent: 'user-open' })
    }
  }
  // Switch point: a server workspace's closed tabs are its main's to reopen.
  const owner = ORCA_LAYOUT_OWNER_IS_MAIN
    ? runtimeEnvironmentIdForWorkspaceOwner(state, { workspaceId: worktreeId })
    : null
  const environmentId = owner?.kind === 'resolved' ? owner.environmentId?.trim() : undefined
  if (!environmentId) {
    if (state.reopenClosedTab(worktreeId)) {
      reveal()
    }
    return
  }
  void import('@/runtime/web-session-tabs-sync/actions/web-runtime-closed-tab-reopen').then(
    async ({ reopenServerClosedTab }) => {
      const reopened = await reopenServerClosedTab(environmentId, worktreeId)
      if (
        reopened === 'reopened' ||
        (reopened === 'unsupported' && useAppStore.getState().reopenClosedTab(worktreeId))
      ) {
        reveal()
      }
    }
  )
}
