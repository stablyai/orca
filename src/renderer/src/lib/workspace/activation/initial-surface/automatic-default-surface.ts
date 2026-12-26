import { useAppStore } from '@/store'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { resolveWorktreeExecutionHostPlatform } from '@/runtime/hosts/platform/execution-host-facts'
import { localWorktreeIdentityKey } from '../../../../../../shared/worktree/id'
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
  if (row || !host) {
    return Boolean(row?.removalError)
  }
  return catalogHasFailedRemoval(state, worktreeId, host, (candidate) => {
    // The catalog index folds Unicode spellings even on disks where they can be siblings.
    const fact = resolveWorktreeExecutionHostPlatform(
      state,
      readRuntimeStatuses(),
      candidate,
      null,
      host
    )
    return (
      fact.kind !== 'known' ||
      localWorktreeIdentityKey(worktreeId, fact.platform) ===
        localWorktreeIdentityKey(candidate, fact.platform)
    )
  })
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
