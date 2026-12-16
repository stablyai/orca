import { gitGraphScope, gitGraphScopeInputs } from '@/lib/source-control/graph/git-graph-tab'
import { shallow } from '@/store/shallow'
import { useAppStore } from '@/store'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { GitHistoryRefs } from '../../../../../shared/git/history/git-history-types'

export type GitGraphHistoryControllerOptions = {
  refs?: GitHistoryRefs
  executionHostId?: ExecutionHostId
  wakeWslDistroOnAttach?: boolean
}

export function gitGraphHistoryFilterFor(worktreeId: string): GitHistoryRefs {
  return useAppStore.getState().gitGraphFiltersByWorktree?.[worktreeId] ?? 'all'
}

export function gitGraphHistoryInputsChanged(
  state: ReturnType<typeof useAppStore.getState>,
  previous: ReturnType<typeof useAppStore.getState>,
  worktreeId: string
): boolean {
  return (
    state.openFiles !== previous.openFiles ||
    state.gitGraphFiltersByWorktree?.[worktreeId] !==
      previous.gitGraphFiltersByWorktree?.[worktreeId] ||
    !shallow(gitGraphScopeInputs(state), gitGraphScopeInputs(previous))
  )
}

function changedKnown<T>(previous: T | undefined, next: T | undefined): boolean {
  return previous !== undefined && next !== undefined && previous !== next
}

export function gitGraphHistoryRepositoryChanged(
  state: ReturnType<typeof useAppStore.getState>,
  previous: ReturnType<typeof useAppStore.getState>,
  worktreeId: string,
  executionHostId?: ExecutionHostId,
  inputsChanged = true
): boolean {
  const compare = state.gitBranchCompareSummaryByWorktree?.[worktreeId]
  const previousCompare = previous.gitBranchCompareSummaryByWorktree?.[worktreeId]
  const headChanged = changedKnown(
    previous.gitStatusHeadByWorktree?.[worktreeId],
    state.gitStatusHeadByWorktree?.[worktreeId]
  )
  const compareChanged =
    changedKnown(previousCompare?.baseOid, compare?.baseOid) ||
    changedKnown(previousCompare?.headOid, compare?.headOid)
  if (headChanged || compareChanged) {
    return true
  }
  if (!inputsChanged) {
    return false
  }
  const scope = gitGraphScope(worktreeId, state, executionHostId)
  const previousScope = gitGraphScope(worktreeId, previous, executionHostId)
  return (
    changedKnown(previousScope?.worktree.head, scope?.worktree.head) ||
    changedKnown(previousScope?.worktree.branch, scope?.worktree.branch)
  )
}

export function subscribeGitGraphHistoryChanges(
  worktreeId: string,
  getExecutionHostId: () => ExecutionHostId | undefined,
  onChange: (repositoryChanged: boolean) => void
): () => void {
  return useAppStore.subscribe((state, previous) => {
    const inputsChanged = gitGraphHistoryInputsChanged(state, previous, worktreeId)
    const repositoryChanged = gitGraphHistoryRepositoryChanged(
      state,
      previous,
      worktreeId,
      getExecutionHostId(),
      inputsChanged
    )
    if (inputsChanged || repositoryChanged) {
      onChange(repositoryChanged)
    }
  })
}

export function resolveGitGraphHistoryHost(
  worktreeId: string,
  state: ReturnType<typeof useAppStore.getState>,
  pinnedExecutionHostId?: ExecutionHostId,
  fallback?: ExecutionHostId
): ExecutionHostId | undefined {
  if (pinnedExecutionHostId !== undefined) {
    return pinnedExecutionHostId
  }
  const file = state.openFiles.find((file) => file.id === `${worktreeId}::git-graph`)
  return (
    file?.operationProvenance?.generation.route.executionHostId ??
    fallback ??
    gitGraphScope(worktreeId, state)?.route.executionHostId ??
    undefined
  )
}
