import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { resolve } from 'node:path'
import type { Repo } from '../../../shared/repository/repo-types'
import type { Store } from '../../persistence/loading-store/store'
import type { StatsCollector } from '../../stats/collector'
import {
  createHostedReview,
  getHostedReviewCreationEligibility
} from '../../source-control/hosted-review-creation'
import { createStackedHostedReview } from '../../source-control/stacked-hosted-review-creation'
import type {
  CreateHostedReviewArgs,
  CreateStackedHostedReviewArgs,
  HostedReviewCreationEligibilityArgs
} from '../../../shared/source-control/hosted-review/hosted-review-contracts'
import { resolveRegisteredWorktreePath } from '../../workspaces/authorized-roots/registered-worktree-roots-cache'
import {
  isLocalPathInCurrentWorktreeCatalog,
  listRepoWorktreeGraph
} from '../../workspaces/catalog/repo-worktrees'
import {
  getLocalProjectGhExecOptions,
  getLocalProjectWorktreeGitOptions
} from '../../workspaces/execution-host/project-runtime-git-options'
import { getHostedReviewCreationOptions } from '../../runtime/workspaces/source-control/hosted-review-checkouts'
import { countPR } from '../../stats/count-pr'
import { getRepoSshConnectionId } from '../../../shared/execution-host/execution-host'
import { getStoredRepoExecutionHostId } from '../../workspaces/execution-host/repo-execution-host'
import { guardWslUncPathAccess } from '../../wsl/filesystem/wsl-unc-access-gate'
import {
  assertRegisteredRepo,
  assertRegisteredRepoForBranch,
  normalizeRemoteHostedReviewPath
} from './hosted-review-for-branch'

async function resolveHostedReviewWorktreePath(
  repo: Repo,
  store: Store,
  worktreePath: string | undefined,
  /** Read-only checks may trust a fresh catalog; creating a review re-lists Git first. */
  membership: 'cached-ok' | 'live',
  keepDistrosStopped = false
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
  const localGitOptions = {
    ...getLocalProjectWorktreeGitOptions(store, repo),
    ...(keepDistrosStopped ? { keepDistrosStopped } : {})
  }
  // Why: a write refuses on a failed listing with Git's own error, not a false "does not belong".
  const listing = { strict: membership === 'live' }
  const repoWorktrees = await listRepoWorktreeGraph(
    repo,
    Object.keys(localGitOptions).length > 0 ? localGitOptions : undefined,
    listing
  )
  if (!repoWorktrees.some((worktree) => resolve(worktree.path) === resolvedWorktreePath)) {
    throw new Error('Access denied: worktree does not belong to repository')
  }
  return resolvedWorktreePath
}

export function registerHostedReviewHandlers(
  store: Store,
  stats: StatsCollector,
  ipc: IpcHandleRegistrar
): void {
  ipc.handle(
    'hostedReview:getCreationEligibility',
    async (_event, args: HostedReviewCreationEligibilityArgs) => {
      const repo = assertRegisteredRepoForBranch(args, store)
      const localGitOptions = getLocalProjectGhExecOptions(store, repo)
      const wake = args.wakeWslDistro === true
      // Source Control asks on mount; only the user's Create PR may start a stopped distro.
      return guardWslUncPathAccess(
        repo.path,
        () =>
          // The worktree may be in a distro its project isn't in.
          guardWslUncPathAccess(
            args.worktreePath ?? repo.path,
            async () => {
              const worktreePath = await resolveHostedReviewWorktreePath(
                repo,
                store,
                args.worktreePath,
                'cached-ok',
                !wake
              )
              return getHostedReviewCreationEligibility({
                ...args,
                repoPath: worktreePath,
                executionHostId: getStoredRepoExecutionHostId(repo),
                localGitExecOptions: { ...localGitOptions, admissionTier: 'interactive' as const }
              })
            },
            { wake }
          ),
        { wake, wslDistro: localGitOptions.wslDistro }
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
    const executionOptions = await getHostedReviewCreationOptions(repo, {
      localGitExecOptions: {
        ...getLocalProjectGhExecOptions(store, repo),
        admissionTier: 'interactive'
      }
    })
    const input = {
      provider: args.provider,
      base: args.base,
      head: args.head,
      title: args.title,
      body: args.body,
      draft: args.draft,
      ...(args.useTemplate !== undefined ? { useTemplate: args.useTemplate } : {}),
      targetRepo: args.targetRepo
    }
    const executionHostId = getStoredRepoExecutionHostId(repo)
    const result = await createHostedReview(worktreePath, input, executionHostId, executionOptions)
    if (result.ok) {
      countPR(stats, repo.id, result)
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
    const executionOptions = await getHostedReviewCreationOptions(repo, {
      localGitExecOptions: {
        ...getLocalProjectGhExecOptions(store, repo),
        admissionTier: 'interactive'
      }
    })
    const input = {
      provider: args.provider,
      base: args.base,
      head: args.head,
      title: args.title,
      body: args.body,
      draft: args.draft,
      ...(args.useTemplate !== undefined ? { useTemplate: args.useTemplate } : {}),
      targetRepo: args.targetRepo
    }
    const result = await createStackedHostedReview(
      worktreePath,
      input,
      getStoredRepoExecutionHostId(repo),
      executionOptions
    )
    if (result.ok) {
      countPR(stats, repo.id, result)
    }
    return result
  })
}
