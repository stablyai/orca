import { resolveWorkspaceHistoryEntry } from '@/store/slices/ui/workspace-navigation-live-entry'
import { isViewEntry } from '@/store/slices/ui/workspace-navigation-history'
import { useAppStore } from '@/store'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { runtimeEnvironmentIdForWorkspaceOwner } from '@/lib/workspace/ownership/resolve-owner'

export function reopenClosedWorkspaceTab(activeWorktreeId: string | null): void {
  const state = useAppStore.getState()
  // Closing the last tab lands on welcome without discarding the workspace navigation entry.
  const previous = state.worktreeNavHistory[state.worktreeNavHistoryIndex]
  const visit =
    !activeWorktreeId && typeof previous === 'string' && !isViewEntry(previous)
      ? resolveWorkspaceHistoryEntry(previous, state)
      : undefined
  const worktreeId = activeWorktreeId ?? visit?.id
  if (!worktreeId) {
    return
  }
  const reveal = (): void => {
    if (!activeWorktreeId) {
      // Same activation as history replay: entries may be folder workspace keys, and this is a user open.
      activateAndRevealWorkspace(worktreeId, {
        navigationIntent: 'user-open',
        executionHostId: visit?.hostId
      })
    }
  }
  // A server workspace's closed tabs are its main's to reopen.
  const owner = runtimeEnvironmentIdForWorkspaceOwner(state, {
    workspaceId: worktreeId,
    hostId: visit?.hostId
  })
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
