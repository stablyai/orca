import type { HostedReviewLocalGitOptions } from '../source-control/hosted-review-git-options'
import { localGitRuntimeDistro } from '../git/command-runner/host-routing/local-git-runtime-route'
import { assertWslUncPathRunning } from '../wsl/filesystem/wsl-unc-access-gate'
import { hostname } from 'node:os'
import { z } from 'zod'
import type { Repo } from '../../shared/repository/repo-types'
import type { GitCodeConnectionStatus } from '../../shared/source-control/hosted-review/hosted-review-contracts'
import {
  getStoredRepoExecutionHostId,
  requireRepoLocalGitRoute
} from '../workspaces/execution-host/repo-execution-host'
import { HostedReviewApiRequestError } from '../source-control/hosted-review-api-request'
import { gitCodeForgeProvider, gitCodeRepositoryPair } from './provider'
import { gitCodeRequest } from './api-request'

export function gitCodeAccessFailure(error: unknown) {
  if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
    return 'not-installed'
  }
  if (error instanceof HostedReviewApiRequestError) {
    if (error.status === 401) {
      return 'unauthorized'
    }
    if (error.status === 403) {
      return 'forbidden'
    }
    if (error.status === 404) {
      return 'not-found'
    }
  }
  return 'unavailable'
}

export async function gitCodeConnectionStatus(
  repo?: Repo,
  localGitExecOptions?: HostedReviewLocalGitOptions
): Promise<GitCodeConnectionStatus> {
  const result: GitCodeConnectionStatus = {
    host: hostname(),
    account: null,
    repository: null,
    access: 'no-repository'
  }
  const context = repo
    ? {
        repoPath: repo.path,
        executionHostId: getStoredRepoExecutionHostId(repo),
        localGitExecOptions
      }
    : undefined
  try {
    if (repo) {
      requireRepoLocalGitRoute(repo)
      await assertWslUncPathRunning(
        repo.path,
        localGitExecOptions?.wslDistro ?? localGitRuntimeDistro(repo.path)
      )
    }
    if (context && (await gitCodeForgeProvider.resolveRepository(context))) {
      result.repository = (await gitCodeRepositoryPair(context)).target
    }
    result.account = z
      .object({ login: z.string().min(1) })
      .parse(await gitCodeRequest('user', undefined, context)).login
    if (result.repository) {
      await gitCodeRequest(`repos/${result.repository}/pulls?per_page=1`, undefined, context)
      result.access = 'readable'
    }
  } catch (error) {
    result.access = gitCodeAccessFailure(error)
  }
  return result
}
