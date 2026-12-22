import { useAppStore } from '@/store'
import { shouldAutoCreateInitialTerminal } from '@/lib/workspace/activation/initial-surface/initial-terminal'
import { catalogHasFailedRemoval } from '@/store/slices/worktrees/listing/worktree-catalog-absence'
import { hasSplitLandingGroup } from '@/store/slices/tabs/split-landing-groups'
import { onScreenHostId } from '@/store/slices/workspace-attention/workspace-unread-flag-reads'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'

/** A default shell in a failed-delete leftover holds the folder open (Windows) and fails the retry. */
export function awaitsWorktreeDeleteRetry(
  worktreeId: string,
  executionHostId?: ExecutionHostId
): boolean {
  const state = useAppStore.getState()
  const host = executionHostId ?? onScreenHostId(state, worktreeId) ?? undefined
  const row = state.getKnownWorktreeById(worktreeId, host)
  return row
    ? Boolean(row.removalError)
    : Boolean(host && catalogHasFailedRemoval(state, worktreeId, host))
}

/** Automatic default-surface creation; a waiting split chooser is the surface the user left. Recovery inventory keeps the plain count. */
export function shouldSeedDefaultSurface(
  worktreeId: string,
  renderableTabCount: number,
  hasPersistedTerminalState = false
): boolean {
  return (
    shouldAutoCreateInitialTerminal(renderableTabCount, hasPersistedTerminalState) &&
    !hasSplitLandingGroup(useAppStore.getState(), worktreeId) &&
    !awaitsWorktreeDeleteRetry(worktreeId)
  )
}
