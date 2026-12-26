import type { ClassifiedError } from '../../../shared/errors/classified-error'
import type { GitHubRepositoryIdentity as GitHubOwnerRepo } from '../../../shared/github/repositories/repository-identity'
import type { IssueInfo } from '../../../shared/github/pull-requests/pull-request-types'
import type { IssueSourcePreference } from '../../../shared/repository/repo-types'
import { errorMessage } from '../../../shared/errors/error-message'
import { mapIssueInfo } from '../api/github-read-response'
import type { LocalGitExecOptions } from '../repositories/github-repository-identity'
import {
  getIssueGitHubApiRepository,
  resolveGitHubRepoExecution,
  resolveIssueGitHubApiRepositorySource
} from '../repositories/github-api-repository'
// prettier-ignore
import { ghExecFileAsync } from '../../git/command-runner/hosted-cli/gh-exec-file'
import { acquire, release } from '../execution/github-operation-slots'
import { classifyListIssuesError } from '../api/gh-error-classification'
import { revalidateGitHubRestJson } from '../api/github-rest-revalidation'
import { noteRepositoryRateLimitSpend, repositoryRateLimitGuard } from '../api/rate-limit'

// Keep successful-empty and failed listings distinguishable; fallback toasts belong to the Tasks envelope.
export type IssueListResult = {
  items: IssueInfo[]
  error?: ClassifiedError
}

/** Linked URLs pin the repository; number-only links keep heuristic resolution so list preference cannot retarget them. */
export async function getIssue(
  repoPath: string,
  issueNumber: number,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {},
  repositoryOverride?: GitHubOwnerRepo
): Promise<IssueInfo | null> {
  const { ownerRepo, ghOptions } = await resolveGitHubRepoExecution(
    repoPath,
    repositoryOverride ??
      (() => getIssueGitHubApiRepository(repoPath, connectionId, localGitOptions)),
    connectionId,
    localGitOptions
  )
  // Without local cwd, unresolved connection-backed or pinned requests could target gh's default repository.
  if ((connectionId || repositoryOverride) && !ownerRepo) {
    return null
  }
  const bucket = ownerRepo ? 'core' : 'graphql'
  if (repositoryRateLimitGuard(ownerRepo, bucket, ghOptions).blocked) {
    return null
  }
  await acquire(undefined, 'refresh')
  try {
    if (ownerRepo) {
      // ETag revalidation avoids spending primary quota when the issue has not changed.
      const stdout = await revalidateGitHubRestJson(
        ownerRepo,
        `repos/${ownerRepo.owner}/${ownerRepo.repo}/issues/${issueNumber}`,
        ghOptions
      )
      const data = JSON.parse(stdout)
      return mapIssueInfo(data)
    }
    // Local compatibility path relies on gh repository discovery.
    const { stdout } = await ghExecFileAsync(
      ['issue', 'view', String(issueNumber), '--json', 'number,title,state,url,labels,body'],
      ghOptions
    )
    noteRepositoryRateLimitSpend(null, 'graphql', 1, ghOptions)
    const data = JSON.parse(stdout)
    return mapIssueInfo(data)
  } catch {
    return null
  } finally {
    release()
  }
}

/** Return classified failures separately so unavailable repositories cannot look like empty backlogs. */
export async function listIssues(
  repoPath: string,
  limit = 20,
  preference?: IssueSourcePreference,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<IssueListResult> {
  const { ownerRepo, ghOptions } = await resolveGitHubRepoExecution(
    repoPath,
    async () =>
      (
        await resolveIssueGitHubApiRepositorySource(
          repoPath,
          preference,
          connectionId,
          localGitOptions
        )
      ).source,
    connectionId,
    localGitOptions
  )
  // Refuse unresolved remote identities rather than listing gh's default repository.
  if (connectionId && !ownerRepo) {
    return {
      items: [],
      error: {
        type: 'not_found',
        message: 'Could not resolve GitHub owner/repo for this repository'
      }
    }
  }
  const bucket = ownerRepo ? 'core' : 'graphql'
  if (repositoryRateLimitGuard(ownerRepo, bucket, ghOptions).blocked) {
    return {
      items: [],
      error: {
        type: 'rate_limited',
        message: 'GitHub API rate limit reached'
      }
    }
  }
  await acquire()
  try {
    if (ownerRepo) {
      const { stdout } = await ghExecFileAsync(
        [
          'api',
          '--cache',
          '120s',
          `repos/${ownerRepo.owner}/${ownerRepo.repo}/issues?per_page=${limit}&state=open&sort=updated&direction=desc`
        ],
        ghOptions
      )
      noteRepositoryRateLimitSpend(ownerRepo, 'core', 1, ghOptions)
      const data = JSON.parse(stdout) as Record<string, unknown>[]
      // GitHub REST issues includes PRs; exclude them from this issue-only result.
      return {
        items: data
          .filter((d) => !('pull_request' in d))
          .map((d) => mapIssueInfo(d as Parameters<typeof mapIssueInfo>[0]))
      }
    }
    // Local compatibility path relies on gh repository discovery.
    const { stdout } = await ghExecFileAsync(
      ['issue', 'list', '--json', 'number,title,state,url,labels', '--limit', String(limit)],
      ghOptions
    )
    noteRepositoryRateLimitSpend(null, 'graphql', 1, ghOptions)
    const data = JSON.parse(stdout) as unknown[]
    return {
      items: data.map((d) => mapIssueInfo(d as Parameters<typeof mapIssueInfo>[0]))
    }
  } catch (err) {
    const stderr = errorMessage(err)
    return {
      items: [],
      error: classifyListIssuesError(stderr)
    }
  } finally {
    release()
  }
}
