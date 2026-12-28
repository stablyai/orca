import type { GitHubRepositoryIdentity as GitHubOwnerRepo } from '../../../../shared/github/repositories/repository-identity'
import type { GitHubPRFile } from '../../../../shared/github/pull-requests/pull-request-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { LocalProjectGhExecOptions } from '../../../workspaces/execution-host/project-runtime-git-options'
import { getIssue } from '../../../github/issues/issues'
import { getPRCheckDetails } from '../../../github/client/check/get-pr-check-details'
import { getPRChecks } from '../../../github/client/check/get-pr-checks'
import { getPRComments } from '../../../github/client/fetch/get-pr-comments'
import { getPRFileContents } from '../../../github/pull-requests/files/pull-request-file-contents'
import { getRepoRoutingConnectionId } from '../../../../shared/execution-host/execution-host'
import type { GitHubPRRefreshReason } from '../../../../shared/github/pull-requests/refresh/pull-request-refresh-types'
import { readGitHubRepoPathUnlessWslStopped } from '../../../github/repositories/github-repo-routing'

type LocalGitArgs = [] | [LocalProjectGhExecOptions]

type RuntimeGitHubReviewQueryCommandsDeps = {
  resolveRepo: (selector: string) => Promise<Repo>
  getLocalGitArgs: (repo: Repo) => LocalGitArgs
}

// A client's poll or open is passive; only an explicit `wakeWslDistro` may start a stopped distro.
export class RuntimeGitHubReviewQueryCommands {
  constructor(private readonly deps: RuntimeGitHubReviewQueryCommandsDeps) {}

  /** `wake`: 'never' where no client act of this read can start the distro, so the hint names a terminal. */
  private readUnlessWslStopped<T>(
    repo: Repo,
    read: (localGitArgs: LocalGitArgs) => Promise<T>,
    wake: boolean | undefined | 'never'
  ): Promise<T> {
    const localGitArgs = this.deps.getLocalGitArgs(repo)
    return readGitHubRepoPathUnlessWslStopped(
      repo.path,
      localGitArgs[0]?.wslDistro,
      () => read(localGitArgs),
      wake === true ? { wake: true } : wake === 'never' ? { retryStartsIt: false } : {}
    )
  }

  async getRepoIssue(
    repoSelector: string,
    number: number,
    ownerRepo?: GitHubOwnerRepo
  ): Promise<Awaited<ReturnType<typeof getIssue>>> {
    const repo = await this.deps.resolveRepo(repoSelector)
    return this.readUnlessWslStopped(
      repo,
      (localGitArgs) =>
        getIssue(repo.path, number, getRepoRoutingConnectionId(repo), localGitArgs[0], ownerRepo),
      'never'
    )
  }

  async getRepoPRChecks(
    repoSelector: string,
    prNumber: number,
    headSha?: string,
    prRepo?: GitHubOwnerRepo | null,
    options?: {
      noCache?: boolean
      userRefresh?: boolean
      reason?: GitHubPRRefreshReason
      wakeWslDistro?: boolean
    }
  ): Promise<Awaited<ReturnType<typeof getPRChecks>>> {
    const repo = await this.deps.resolveRepo(repoSelector)
    const { reason, wakeWslDistro, ...readOptions } = options ?? {}
    return this.readUnlessWslStopped(
      repo,
      (localGitArgs) =>
        getPRChecks(
          repo.path,
          prNumber,
          headSha,
          prRepo ?? null,
          // Only a client's timer is capped by this host's cadence; other reasons stay fresh.
          { ...readOptions, timed: reason === 'swr' },
          getRepoRoutingConnectionId(repo),
          ...localGitArgs
        ),
      wakeWslDistro
    )
  }

  async getRepoPRCheckDetails(
    repoSelector: string,
    args: {
      checkRunId?: number
      workflowRunId?: number
      checkName?: string
      url?: string | null
      prRepo?: GitHubOwnerRepo | null
    },
    signal?: AbortSignal,
    options: { wakeWslDistro?: boolean } = {}
  ): Promise<Awaited<ReturnType<typeof getPRCheckDetails>>> {
    const repo = await this.deps.resolveRepo(repoSelector)
    return this.readUnlessWslStopped(
      repo,
      (localGitArgs) =>
        getPRCheckDetails(
          repo.path,
          { ...args, prRepo: args.prRepo ?? null },
          getRepoRoutingConnectionId(repo),
          localGitArgs[0] ?? {},
          signal
        ),
      options.wakeWslDistro
    )
  }

  async getRepoPRComments(
    repoSelector: string,
    prNumber: number,
    prRepo?: GitHubOwnerRepo | null,
    options?: { noCache?: boolean; wakeWslDistro?: boolean }
  ): Promise<Awaited<ReturnType<typeof getPRComments>>> {
    const repo = await this.deps.resolveRepo(repoSelector)
    const { wakeWslDistro, ...readOptions } = options ?? {}
    return this.readUnlessWslStopped(
      repo,
      (localGitArgs) =>
        getPRComments(
          repo.path,
          prNumber,
          { ...readOptions, prRepo: prRepo ?? null },
          getRepoRoutingConnectionId(repo),
          ...localGitArgs
        ),
      wakeWslDistro
    )
  }

  async getRepoPRFileContents(
    repoSelector: string,
    args: {
      prNumber: number
      prRepo?: GitHubOwnerRepo | null
      path: string
      oldPath?: string
      status: GitHubPRFile['status']
      headSha: string
      baseSha: string
    },
    options: { wakeWslDistro?: boolean } = {}
  ): Promise<Awaited<ReturnType<typeof getPRFileContents>>> {
    const repo = await this.deps.resolveRepo(repoSelector)
    return this.readUnlessWslStopped(
      repo,
      (localGitArgs) =>
        getPRFileContents({
          repoPath: repo.path,
          connectionId: getRepoRoutingConnectionId(repo),
          localGitOptions: localGitArgs[0],
          ...args
        }),
      options.wakeWslDistro
    )
  }
}
