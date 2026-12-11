import { useAppStore } from '@/store'
import { isWorktreeRemovalPendingOrFailed } from '@/components/sidebar/workspace-actions/deletion/worktree-delete-state-host-match'
import { shouldAutoCreateInitialTerminal } from '@/lib/workspace/activation/initial-surface/initial-terminal'
import { hasSplitLandingGroup } from '@/store/slices/tabs/split-landing-groups'

/** Automatic default-surface creation; a waiting split chooser is the surface the user left. Recovery inventory keeps the plain count. */
export function shouldSeedDefaultSurface(
  worktreeId: string,
  renderableTabCount: number,
  hasPersistedTerminalState = false
): boolean {
  const state = useAppStore.getState()
  return (
    !isWorktreeRemovalPendingOrFailed(state, worktreeId) &&
    shouldAutoCreateInitialTerminal(renderableTabCount, hasPersistedTerminalState) &&
    !hasSplitLandingGroup(state, worktreeId)
  )
}
