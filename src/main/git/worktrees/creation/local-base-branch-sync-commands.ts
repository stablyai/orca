import {
  syncLocalBaseBranchToRemote,
  undoLocalBaseBranchSync,
  type LocalBaseBranchSyncRequest,
  type LocalBaseBranchSyncResult,
  type LocalBaseBranchUndoRequest,
  type LocalBaseBranchUndoResult
} from '../../../../shared/worktree/base-refs/local-base-branch-sync'
import { runWithGitReadCacheInvalidation } from '../../source-control/git-read-cache-invalidation'
import type { GitWorktreeExecOptions } from '../worktree-operation-options'
import { localBaseBranchGit } from './worktree-base-refresh'

/** The "main not updated" card's Sync, on the host that ran the refresh. */
export function syncLocalBaseBranch(
  repoPath: string,
  request: LocalBaseBranchSyncRequest,
  options: GitWorktreeExecOptions = {}
): Promise<LocalBaseBranchSyncResult> {
  return runWithGitReadCacheInvalidation(() =>
    syncLocalBaseBranchToRemote(localBaseBranchGit(options), repoPath, request)
  )
}

export function undoLocalBaseBranchSyncOnHost(
  repoPath: string,
  request: LocalBaseBranchUndoRequest,
  options: GitWorktreeExecOptions = {}
): Promise<LocalBaseBranchUndoResult> {
  return runWithGitReadCacheInvalidation(() =>
    undoLocalBaseBranchSync(localBaseBranchGit(options), repoPath, request)
  )
}
