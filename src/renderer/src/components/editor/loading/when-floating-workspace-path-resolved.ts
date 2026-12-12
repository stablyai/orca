import { useAppStore } from '@/store/index'
import { isFloatingWorkspaceId } from '../../../../../shared/workspace/identity/floating-workspace-worktree'

// Why: a floating read owned before its directory lands is judged stale when it does and dropped, leaving "Loading...".
export function whenFloatingWorkspacePathResolved(worktreeId: string | undefined): Promise<void> {
  if (!isFloatingWorkspaceId(worktreeId) || useAppStore.getState().floatingWorkspacePath) {
    return Promise.resolve()
  }
  return new Promise((resolve) => {
    const unsubscribe = useAppStore.subscribe((state) => {
      if (state.floatingWorkspacePath) {
        unsubscribe()
        resolve()
      }
    })
  })
}
