import { preserveRegisteredMainWorktreePath } from '../../workspaces/catalog/registered-main-worktree-path'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { readTaskFolderReview } from '../../source-control/task-folder-review'
import { posix, resolve } from 'node:path'

import type { Repo } from '../../../shared/repository/repo-types'
import type { Store } from '../../persistence/loading-store/store'
import type { StatsCollector } from '../../stats/collector'
import {
  createHostedReview,
  getHostedReviewCreationEligibility
} from '../../source-control/hosted-review-creation'
import { createStackedHostedReview } from '../../source-control/stacked-hosted-review-creation'
import {
  type CreateHostedReviewArgs,
  type CreateStackedHostedReviewArgs,
  type HostedReviewCreationEligibilityArgs,
  type HostedReviewForBranchArgs,
  hostedReviewForBranchReply
} from '../../../shared/source-control/hosted-review/hosted-review-contracts'
import { readHostedReviewForBranch } from '../../source-control/hosted-review'
import { resolveRegisteredWorktreePath } from '../worktrees/removal/registered-worktree-roots-cache'
import {
  isLocalPathInCurrentWorktreeCatalog,
  listRepoWorktreeGraph
} from '../../workspaces/catalog/repo-worktrees'
import {
  getLocalProjectGhExecOptions,
  getLocalProjectWorktreeGitOptions
} from '../../workspaces/execution-host/project-runtime-git-options'
import { getWorktreeSharedLinkPathsAsync } from '../../git/worktrees/content-paths/worktree-shared-directories'
import {
  getRepoExecutionHostId,
  getRepoSshConnectionId
} from '../../../shared/execution-host/execution-host'
import { getStoredRepoExecutionHostId } from '../../workspaces/execution-host/repo-execution-host'
import { guardWslUncPathAccess } from '../../wsl/filesystem/wsl-unc-access-gate'

function assertRegisteredRepo(repoPath: string, store: Store, repoId?: string): Repo {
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

function assertRegisteredRepoForBranch(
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

async function resolveHostedReviewWorktreePath(
  repo: Repo,
  store: Store,
  worktreePath: string | undefined,
  /** Read-only checks may trust a fresh catalog; creating a review re-lists Git first. */
  membership: 'cached-ok' | 'live'
): Promise<string> {
  if (!worktreePath) {
    return repo.path
  }
  if (getRepoSshConnectionId(repo)) {
    const remoteWorktreePath = normalizeRemoteHostedReviewPath(worktreePath)
    const repoWorktrees = await listRepoWorktreeGraph(repo)
    if (
      !repoWorktrees.some(
        (worktree) => normalizeRemoteHostedReviewPath(worktree.path) === remoteWorktreePath
      )
    ) {
      throw new Error('Access denied: worktree does not belong to repository')
    }
    return remoteWorktreePath
  }
  const resolvedWorktreePath = await resolveRegisteredWorktreePath(worktreePath, store)
  if (
    membership === 'cached-ok' &&
    isLocalPathInCurrentWorktreeCatalog(
      store,
      repo,
      (path) => resolve(path) === resolvedWorktreePath
    )
  ) {
    return resolvedWorktreePath
  }
  const localGitOptions = getLocalProjectWorktreeGitOptions(store, repo)
  // Why: a write refuses on a failed listing with Git's own error, not a false "does not belong".
  const listing = { strict: membership === 'live' }
  const repoWorktrees = await listRepoWorktreeGraph(
    repo,
    Object.keys(localGitOptions).length > 0 ? localGitOptions : undefined,
    listing
  )
  const matches = (worktree: { path: string }) => resolve(worktree.path) === resolvedWorktreePath
  if (
    !repoWorktrees.some(matches) &&
    !(await preserveRegisteredMainWorktreePath(store, repo, repoWorktrees)).some(matches)
  ) {
    throw new Error('Access denied: worktree does not belong to repository')
  }
  return resolvedWorktreePath
}

function normalizeRemoteHostedReviewPath(remotePath: string): string {
  if (!remotePath || remotePath.includes('\0')) {
    throw new Error('Access denied: invalid worktree path')
  }
  // Remote paths use POSIX rules; Windows resolve would rewrite their identity.
  const normalized = posix.normalize(remotePath)
  return normalized.length > 1 ? normalized.replace(/\/+$/, '') : normalized
}

export function registerHostedReviewHandlers(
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

  ipc.handle(
    'hostedReview:getCreationEligibility',
    async (_event, args: HostedReviewCreationEligibilityArgs) => {
      const repo = assertRegisteredRepoForBranch(args, store)
      const localGitOptions = getLocalProjectGhExecOptions(store, repo)
      // Source Control asks on mount; only the user's Create PR may start a stopped distro (E9).
      return guardWslUncPathAccess(
        repo.path,
        async () => {
          const worktreePath = await resolveHostedReviewWorktreePath(
            repo,
            store,
            args.worktreePath,
            'cached-ok'
          )
          return getHostedReviewCreationEligibility({
            ...args,
            repoPath: worktreePath,
            executionHostId: getStoredRepoExecutionHostId(repo),
            localGitExecOptions: { ...localGitOptions, admissionTier: 'interactive' as const }
          })
        },
        { wake: args.wakeWslDistro === true, wslDistro: localGitOptions.wslDistro }
      )
    }
  )

  ipc.handle('hostedReview:create', async (_event, args: CreateHostedReviewArgs) => {
    const repo = assertRegisteredRepo(args.repoPath, store, args.repoId)
    const worktreePath = await resolveHostedReviewWorktreePath(
      repo,
      store,
      args.worktreePath,
      'live'
    )
    const localGitOptions = {
      ...getLocalProjectGhExecOptions(store, repo),
      admissionTier: 'interactive' as const
    }
    // Exclude Orca-owned symlinks from local dirty checks; remote paths must never read or cache unrelated local orca.yaml files (#10451).
    const sharedLinkPaths = getRepoSshConnectionId(repo)
      ? []
      : await getWorktreeSharedLinkPathsAsync(repo)
    const executionOptions =
      Object.keys(localGitOptions).length > 0 || sharedLinkPaths.length > 0
        ? {
            ...(Object.keys(localGitOptions).length > 0
              ? { localGitExecOptions: localGitOptions }
              : {}),
            ...(sharedLinkPaths.length > 0 ? { sharedLinkPaths } : {})
          }
        : undefined
    const input = {
      provider: args.provider,
      base: args.base,
      head: args.head,
      title: args.title,
      body: args.body,
      draft: args.draft,
      ...(args.useTemplate !== undefined ? { useTemplate: args.useTemplate } : {})
    }
    const executionHostId = getStoredRepoExecutionHostId(repo)
    const result = executionOptions
      ? await createHostedReview(worktreePath, input, executionHostId, executionOptions)
      : await createHostedReview(worktreePath, input, executionHostId)
    if (result.ok && !stats.hasCountedPR(result.url)) {
      stats.record({
        type: 'pr_created',
        at: Date.now(),
        repoId: repo.id,
        meta: { prNumber: result.number, prUrl: result.url }
      })
    }
    return result
  })

  ipc.handle('hostedReview:createStacked', async (_event, args: CreateStackedHostedReviewArgs) => {
    const repo = assertRegisteredRepo(args.repoPath, store, args.repoId)
    const worktreePath = await resolveHostedReviewWorktreePath(
      repo,
      store,
      args.worktreePath,
      'live'
    )
    const localGitOptions = {
      ...getLocalProjectGhExecOptions(store, repo),
      admissionTier: 'interactive' as const
    }
    const sharedLinkPaths = getRepoSshConnectionId(repo)
      ? []
      : await getWorktreeSharedLinkPathsAsync(repo)
    const executionOptions = {
      ...(Object.keys(localGitOptions).length > 0 ? { localGitExecOptions: localGitOptions } : {}),
      ...(sharedLinkPaths.length > 0 ? { sharedLinkPaths } : {})
    }
    const input = {
      provider: args.provider,
      base: args.base,
      head: args.head,
      title: args.title,
      body: args.body,
      draft: args.draft,
      ...(args.useTemplate !== undefined ? { useTemplate: args.useTemplate } : {})
    }
    const result = await createStackedHostedReview(
      worktreePath,
      input,
      getStoredRepoExecutionHostId(repo),
      executionOptions
    )
    if (result.ok && !stats.hasCountedPR(result.url)) {
      stats.record({
        type: 'pr_created',
        at: Date.now(),
        repoId: repo.id,
        meta: { prNumber: result.number, prUrl: result.url }
      })
    }
    return result
  })
}
