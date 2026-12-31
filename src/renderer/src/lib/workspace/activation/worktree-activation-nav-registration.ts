import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import {
  setWorktreeNavActivator,
  setWorktreeNavViewActivator
} from '@/store/slices/ui/workspace-navigation-history'
import type { WorktreeNavHistoryViewEntry } from '@/store/slices/ui/workspace-navigation-history'

type ActivateFn = (
  worktreeId: string,
  opts: { navigationIntent: 'user-open'; executionHostId?: ExecutionHostId }
) => unknown
type ViewActivateFn = (entry: WorktreeNavHistoryViewEntry) => void

export function registerWorktreeActivation(
  activate: ActivateFn,
  activateView: ViewActivateFn
): void {
  // Why: back/forward is the user reopening a workspace they chose, like a sidebar click.
  setWorktreeNavActivator((worktreeId, executionHostId) =>
    activate(worktreeId, { navigationIntent: 'user-open', executionHostId })
  )
  setWorktreeNavViewActivator(activateView)
}
