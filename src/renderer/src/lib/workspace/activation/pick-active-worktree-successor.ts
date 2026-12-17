import type { AppState } from '@/store/types'
import { getIndexedRepoMap } from '@/store/repos/repository-catalog-index'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { isWorktreeRetiredByRemoval } from '../../../../../shared/worktree/removal/removal-visibility'
import { getWorktreeVisitTimestamp } from '@/lib/workspace/activation/worktree-visit-recency'
import { getDeleteStateForWorktreeHost } from '@/components/sidebar/workspace-actions/deletion/worktree-delete-state-host-match'
import { createWorkspaceAsleepCheck } from '@/components/sidebar/worktree-list/listing/sleeping-sweep-visibility'
import { hasWorktreeSleepIntent } from '@/lib/workspace/sleep/worktree-sleep-intent'
import { isSleepingSweepExempt } from '../../../../../shared/workspace-view/workspace-row-filters'
import {
  isRuntimeOwnedSshTargetId,
  parseExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../shared/worktree/types'

// Per-workspace runtimes die with their workspace; choosing a sibling on that host would spawn a terminal on a dead runtime.
function isHostedOnRuntimeOwnedSshTarget(
  worktree: Pick<Worktree, 'hostId' | 'repoId'>,
  repoById: Map<string, Repo>
): boolean {
  const hostIds = [
    worktree.hostId,
    repoById.get(worktree.repoId)?.executionHostId,
    repoById.get(worktree.repoId)?.connectionId
  ]
  return hostIds.some((value) => {
    if (!value) {
      return false
    }
    // connectionId is a raw target id; executionHostId/hostId are `ssh:<targetId>`.
    if (isRuntimeOwnedSshTargetId(value)) {
      return true
    }
    const parsed = parseExecutionHostId(value)
    return parsed?.kind === 'ssh' && isRuntimeOwnedSshTargetId(parsed.targetId)
  })
}

// Like closing a tab: the most recently visited other workspace of the project, else its main one.
export function pickActiveWorktreeSuccessor(
  state: AppState,
  removed: Pick<Worktree, 'repoId'>,
  sleepingSweepRetainedIds: ReadonlySet<string>
): Worktree | null {
  const repoById = getIndexedRepoMap(state.repos)
  // Activating clears sleep intent and seeds a terminal, so a slept row or one "Hide sleeping" hides would be woken.
  const isAsleep = createWorkspaceAsleepCheck(state, sleepingSweepRetainedIds)
  const hidesSleeping =
    state.persistedUIReady && state.workspaceSessionReady && !state.showSleepingWorkspaces
  const wouldWake = (worktree: Worktree): boolean =>
    isAsleep(worktree) &&
    (hasWorktreeSleepIntent(worktree.id) ||
      (hidesSleeping &&
        !isSleepingSweepExempt(worktree.isMainWorktree, state.alwaysShowDefaultBranchWorkspace)))
  const siblings = (selectWorktreesByRepo(state)[removed.repoId] ?? []).filter(
    (worktree) =>
      !getDeleteStateForWorktreeHost(worktree, state.deleteStateByWorktreeId)?.isDeleting &&
      !isWorktreeRetiredByRemoval(worktree) &&
      !isHostedOnRuntimeOwnedSshTarget(worktree, repoById) &&
      !wouldWake(worktree)
  )
  const others = siblings.filter((worktree) => !worktree.isMainWorktree)
  if (others.length > 0) {
    const lastVisited = state.lastVisitedAtByWorktreeId
    return [...others].sort(
      (a, b) =>
        (getWorktreeVisitTimestamp(lastVisited, b) ?? 0) -
        (getWorktreeVisitTimestamp(lastVisited, a) ?? 0)
    )[0]
  }
  return siblings.find((worktree) => worktree.isMainWorktree) ?? null
}
