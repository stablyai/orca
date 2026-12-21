import { posix, resolve } from 'node:path'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import type { Repo } from '../../../shared/repository/repo-types'
import type { Store } from '../../persistence/loading-store/store'
import type { StatsCollector } from '../../stats/collector'
import {
  type HostedReviewForBranchArgs,
  hostedReviewForBranchReply
} from '../../../shared/source-control/hosted-review/hosted-review-contracts'
import { readTaskFolderReview } from '../../source-control/task-folder-review'
import { readHostedReviewForBranch } from '../../source-control/hosted-review'
import {
  getRepoExecutionHostId,
  getRepoSshConnectionId
} from '../../../shared/execution-host/execution-host'
import { getLocalProjectGhExecOptions } from '../../workspaces/execution-host/project-runtime-git-options'
import { getStoredRepoExecutionHostId } from '../../workspaces/execution-host/repo-execution-host'
import { guardWslUncPathAccess } from '../../wsl/filesystem/wsl-unc-access-gate'

export function assertRegisteredRepo(repoPath: string, store: Store, repoId?: string): Repo {
  if (repoId) {
    const repo = store.getRepo(repoId)
    if (!repo || repo.path !== repoPath) {
      throw new Error('Access denied: unknown repository')
    }
    return repo
  }
  const resolvedRepoPath = resolve(repoPath)
  const repo = store.getRepos().find((r) => resolve(r.path) === resolvedRepoPath)
  if (!repo) {
    throw new Error('Access denied: unknown repository path')
  }
  return repo
}

export function assertRegisteredRepoForBranch(
  args: Pick<HostedReviewForBranchArgs, 'repoPath' | 'repoId' | 'repoOwnerExecutionHostId'>,
  store: Store
): Repo {
  if (!args.repoOwnerExecutionHostId) {
    return assertRegisteredRepo(args.repoPath, store, args.repoId)
  }
  const matches = store.getRepos().filter((candidate) => {
    // Check filesystem ownership, not dialability, before applying local path rules.
    const samePath = getRepoSshConnectionId(candidate)
      ? normalizeRemoteHostedReviewPath(candidate.path) ===
        normalizeRemoteHostedReviewPath(args.repoPath)
      : resolve(candidate.path) === resolve(args.repoPath)
    return (
      candidate.id === args.repoId &&
      samePath &&
      getRepoExecutionHostId(candidate) === args.repoOwnerExecutionHostId
    )
  })
  if (matches.length !== 1) {
    throw new Error('Access denied: unknown or ambiguous repository owner')
  }
  return matches[0]
}

export function normalizeRemoteHostedReviewPath(remotePath: string): string {
  if (!remotePath || remotePath.includes('\0')) {
    throw new Error('Access denied: invalid worktree path')
  }
  // Remote paths use POSIX rules; Windows resolve would rewrite their identity.
  const normalized = posix.normalize(remotePath)
  return normalized.length > 1 ? normalized.replace(/\/+$/, '') : normalized
}

/** Sidebar PR cards poll this on every populated boot; PR creation stays in the lazy hosted-review module. */
export function registerHostedReviewForBranchHandler(
  store: Store,
  stats: StatsCollector,
  ipc: IpcHandleRegistrar
): void {
  ipc.handle('hostedReview:forBranch', async (_event, args: HostedReviewForBranchArgs) => {
    if (args.taskFolderWorktreeId) {
      if (args.repoId || args.repoOwnerExecutionHostId) {
        throw new Error('Access denied: conflicting repository owner')
      }
      return readTaskFolderReview(store, args.taskFolderWorktreeId, args)
    }
    const repo = assertRegisteredRepoForBranch(args, store)
    const localGitOptions = {
      ...getLocalProjectGhExecOptions(store, repo),
      admissionTier: args.admissionTier ?? ('background' as const)
    }
    // Sidebar cards and the checks panel poll this for every provider; gh/glab in WSL boot it (E9).
    // Only an explicit Refresh may start a stopped distro; admissionTier is priority only, and
    // the visible scheduler sends 'interactive' for the selected card on a timer.
    const read = await guardWslUncPathAccess(
      repo.path,
      () =>
        readHostedReviewForBranch({
          repoPath: repo.path,
          executionHostId: getStoredRepoExecutionHostId(repo),
          branch: args.branch,
          linkedGitHubPR: args.linkedGitHubPR ?? null,
          fallbackGitHubPR: args.linkedGitHubPR == null ? (args.fallbackGitHubPR ?? null) : null,
          linkedGitLabMR: args.linkedGitLabMR ?? null,
          linkedBitbucketPR: args.linkedBitbucketPR ?? null,
          linkedAzureDevOpsPR: args.linkedAzureDevOpsPR ?? null,
          linkedGiteaPR: args.linkedGiteaPR ?? null,
          ...(args.linkedGitCodePRUrl ? { linkedGitCodePRUrl: args.linkedGitCodePRUrl } : {}),
          currentHeadOid: args.currentHeadOid ?? null,
          ...(args.active === true ? { active: true } : {}),
          ...(args.force === true ? { force: true } : {}),
          ...(args.userRefresh === true ? { userRefresh: true } : {}),
          localGitExecOptions: localGitOptions
        }),
      { wake: args.wakeWslDistro === true, wslDistro: localGitOptions.wslDistro }
    )
    const review = read.review
    if (review?.provider === 'github' && !stats.hasCountedPR(review.url)) {
      stats.record({
        type: 'pr_created',
        at: Date.now(),
        repoId: repo.id,
        meta: { prNumber: review.number, prUrl: review.url }
      })
    }
    return hostedReviewForBranchReply(read, args.reportReadOutcome)
  })
}
