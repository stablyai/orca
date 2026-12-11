// Orca Cloud: a VM build fills the window with its sheet; the empty right panel would only squeeze it.
import type { AppState } from '@/store/types'
import { selectVmBuildSurfaceShown } from '@/lib/workspace/creation/worktree-creation-surface'

export function selectRightSidebarOpenBesideVmBuild(
  state: Pick<
    AppState,
    'rightSidebarOpen' | 'activeView' | 'activePendingCreationId' | 'pendingWorktreeCreations'
  >
): boolean {
  return state.rightSidebarOpen && !selectVmBuildSurfaceShown(state)
}
