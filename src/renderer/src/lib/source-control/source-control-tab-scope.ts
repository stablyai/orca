import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { AppState } from '@/store/types'
import { worktreeGitRows } from '../workspace/ownership/worktree-git-rows'
import { findIndexedRepoOwnerForHost } from '../workspace/ownership/repo-owner-index'
import { isWorktreeRetiredByRemoval } from '../../../../shared/worktree/removal/removal-visibility'
import {
  resolveWorktreeOperationRoute,
  resolveWorktreeOperationRouteForHost,
  type WorktreeOperationRoute,
  type WorktreeOperationRouteState
} from '../workspace/ownership/worktree-operation-route'

export type SourceControlTabState = WorktreeOperationRouteState &
  Pick<AppState, 'repos' | 'worktreesByRepo' | 'detectedWorktreesByRepo'>

export function sourceControlTabScope(
  state: SourceControlTabState,
  worktreeId: string,
  executionHostId?: ExecutionHostId
) {
  const route = executionHostId
    ? resolveWorktreeOperationRouteForHost(state, worktreeId, executionHostId)
    : resolveWorktreeOperationRoute(state, worktreeId)
  if (!route) {
    return null
  }
  const host = route.executionHostId
  const { row: worktree, isTwin } = worktreeGitRows(state, worktreeId, host)
  if (!worktree) {
    return null
  }
  const repo = host ? findIndexedRepoOwnerForHost(state.repos, worktree.repoId, host) : null
  return isWorktreeRetiredByRemoval(worktree) || repo?.kind === 'folder'
    ? null
    : { worktree, route, repo, isTwin }
}

// A host twin has the same tab id but must never inherit another copy's live editor.
export function sourceControlTabRouteConflicts(
  file: AppState['openFiles'][number],
  { route, isTwin }: { route: WorktreeOperationRoute; isTwin: boolean }
): boolean {
  if (!file.operationProvenance && file.sourceControlOwnerHostId) {
    return file.sourceControlOwnerHostId !== route.executionHostId
  }
  const pinned = file.operationProvenance?.generation.route
  return pinned
    ? pinned.executionHostId !== route.executionHostId ||
        pinned.runtimeEnvironmentId !== route.runtimeEnvironmentId
    : isTwin || (file.runtimeEnvironmentId ?? null) !== route.runtimeEnvironmentId
}
