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
