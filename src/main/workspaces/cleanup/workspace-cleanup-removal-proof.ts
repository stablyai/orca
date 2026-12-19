import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import type { WorkspaceCleanupWorkspace } from './workspace-cleanup-workspace'
import type { VerifiedMergedBranchHead } from '../../git/worktrees/worktree-operation-options'
import { worktreeBaseRefFamily } from '../../../shared/worktree/base-refs/base-ref'
import { isFullGitObjectId } from '../../git/refs/resolution/commit-object-ref'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { offlineGitEnv } from '../../git/command-runner/git-environment/git-process-env'
import { getLocalProjectWorktreeGitOptions } from '../execution-host/project-runtime-git-options'
import {
  WORKSPACE_CLEANUP_GIT_READ_TIMEOUT_MS,
  WorkspaceCleanupScanCancelledError,
  withWorkspaceCleanupTimeout
} from '../../ipc/workspace-cleanup/workspace-cleanup-scan-primitives'

function matchesConfiguredBaseBranch(baseRef: string | undefined, branchName: string): boolean {
  const trimmed = baseRef?.trim()
  if (!trimmed) {
    return false
  }
  const lowerBranch = branchName.toLowerCase()
  const family = worktreeBaseRefFamily(trimmed)
  if (family !== null) {
    return family.toLowerCase() === lowerBranch
  }
  if (trimmed.startsWith('refs/')) {
    return false
  }
  const lowerRef = trimmed.toLowerCase()
  return lowerRef === lowerBranch || lowerRef.endsWith(`/${lowerBranch}`)
}

export function readVerifiedMergedBranchHead(
  workspace: WorkspaceCleanupWorkspace
): VerifiedMergedBranchHead | undefined {
  const mergedReview = workspace.input.git.merge?.mergedReview
  if (!mergedReview?.containsHead || !mergedReview.headOid) {
    return undefined
  }
  const branchName = workspace.ref.branch.replace(/^refs\/heads\//, '').trim()
  const headOid = mergedReview.headOid.trim()
  if (
    !branchName ||
    branchName === 'HEAD' ||
    !isFullGitObjectId(headOid) ||
    matchesConfiguredBaseBranch(workspace.repo.worktreeBaseRef, branchName)
  ) {
    return undefined
  }
  return { branchName, headOid }
}

/** A queued cleanup's merged-review proof applies only to the checkout head it actually read. */
export async function readWorkspaceCleanupReviewHeadBlocker(
  store: RuntimeStore,
  workspace: WorkspaceCleanupWorkspace,
  signal?: AbortSignal
): Promise<'git-unknown' | null> {
  const merge = workspace.input.git.merge
  if (
    workspace.input.git.missingCheckout ||
    merge?.mergedReview?.provider !== 'gitea' ||
    !merge.mergedReview.containsHead
  ) {
    return null
  }
  const expectedHead = merge.hostedReview?.headSha?.trim()
  if (!expectedHead || !isFullGitObjectId(expectedHead)) {
    return 'git-unknown'
  }
  try {
    const { stdout } = await withWorkspaceCleanupTimeout(
      (readSignal) =>
        gitExecFileAsync(['rev-parse', '--verify', 'HEAD^{commit}'], {
          ...getLocalProjectWorktreeGitOptions(store, workspace.repo),
          cwd: workspace.ref.path,
          env: offlineGitEnv(),
          admissionTier: 'background',
          signal: readSignal
        }),
      WORKSPACE_CLEANUP_GIT_READ_TIMEOUT_MS,
      'Timed out rechecking the cleanup checkout head.',
      signal
    )
    return stdout.trim().toLowerCase() === expectedHead.toLowerCase() ? null : 'git-unknown'
  } catch (error) {
    if (error instanceof WorkspaceCleanupScanCancelledError) {
      throw error
    }
    return 'git-unknown'
  }
}
