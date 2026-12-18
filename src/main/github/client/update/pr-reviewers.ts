import { invalidateReviewLookupsAfterPRMutation } from '../../pull-requests/refresh/pr-mutation-review-invalidation'
import { ghExecFileAsync } from '../../../git/command-runner/hosted-cli/gh-exec-file'
import { acquire, release } from '../../execution/github-operation-slots'
import type { LocalGitExecOptions } from '../../repositories/github-repository-identity'
import { resolveGitHubRepoExecution } from '../../repositories/github-api-repository'
import type { GitHubRepositoryIdentity as GitHubApiRepository } from '../../../../shared/github/repositories/repository-identity'
import { codeHostFailure } from '../../../../shared/source-control/code-host-failure-copy'

const LOGIN = /^[a-z\d](?:[a-z\d-]{0,37}[a-z\d])?$/i
const TEAM = /^([a-z\d](?:[a-z\d-]{0,37}[a-z\d])?)\/([a-z\d][a-z\d._-]*)$/i

/** A team of another organization can't review this repository; GitHub would reject it anyway. */
export class ReviewerTeamOrganizationError extends Error {}

export function reviewerUpdateArgs(
  repository: GitHubApiRepository,
  prNumber: number,
  logins: string[],
  operation: 'add' | 'remove'
): { args: string[]; stdin?: string } {
  const teams = logins.map((entry) => TEAM.exec(entry))
  const exact = logins.every((login, i) => LOGIN.test(login) || teams[i])
  if (exact) {
    if (teams.some((t) => t && t[1].toLowerCase() !== repository.owner.toLowerCase())) {
      throw new ReviewerTeamOrganizationError(
        `Teams must belong to ${repository.owner} to review this pull request.`
      )
    }
    // One JSON request for people and teams (teams by bare slug). DELETE requires `reviewers`
    // even when only teams go, and form fields can't send an empty list.
    const body = {
      reviewers: logins.filter((_, i) => !teams[i]),
      team_reviewers: teams.flatMap((t) => (t ? [t[2]] : []))
    }
    return {
      args: [
        'api',
        '-X',
        operation === 'add' ? 'POST' : 'DELETE',
        `repos/${repository.owner}/${repository.repo}/pulls/${prNumber}/requested_reviewers`,
        '--input',
        '-'
      ],
      stdin: JSON.stringify(body)
    }
  }
  return {
    args: [
      'pr',
      'edit',
      String(prNumber),
      operation === 'add' ? '--add-reviewer' : '--remove-reviewer',
      logins.join(','),
      '--repo',
      `${repository.owner}/${repository.repo}`
    ]
  }
}

export async function requestPRReviewers(
  repoPath: string,
  prNumber: number,
  reviewers: string[],
  connectionId?: string | null,
  prRepo?: GitHubApiRepository | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<{ ok: true } | { ok: false; error: string }> {
  const logins = reviewers.map((reviewer) => reviewer.trim()).filter(Boolean)
  if (logins.length === 0) {
    return codeHostFailure('github.reviewerRequired')
  }
  const { ownerRepo, ghOptions } = await resolveGitHubRepoExecution(
    repoPath,
    prRepo,
    connectionId,
    localGitOptions
  )
  if (!ownerRepo) {
    return codeHostFailure('github.repoUnresolved')
  }
  await acquire()
  try {
    const { args, stdin } = reviewerUpdateArgs(ownerRepo, prNumber, logins, 'add')
    await ghExecFileAsync(args, stdin === undefined ? ghOptions : { ...ghOptions, stdin })
    return { ok: true }
  } catch (err) {
    const message =
      err instanceof Error ? err.message : typeof err === 'string' ? err : 'Unknown error'
    return { ok: false, error: message }
  } finally {
    invalidateReviewLookupsAfterPRMutation(repoPath, connectionId)
    release()
  }
}

export async function removePRReviewers(
  repoPath: string,
  prNumber: number,
  reviewers: string[],
  connectionId?: string | null,
  prRepo?: GitHubApiRepository | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<{ ok: true } | { ok: false; error: string }> {
  const logins = reviewers.map((reviewer) => reviewer.trim()).filter(Boolean)
  if (logins.length === 0) {
    return codeHostFailure('github.reviewerRequired')
  }
  const { ownerRepo, ghOptions } = await resolveGitHubRepoExecution(
    repoPath,
    prRepo,
    connectionId,
    localGitOptions
  )
  if (!ownerRepo) {
    return codeHostFailure('github.repoUnresolved')
  }
  await acquire()
  try {
    const { args, stdin } = reviewerUpdateArgs(ownerRepo, prNumber, logins, 'remove')
    await ghExecFileAsync(args, stdin === undefined ? ghOptions : { ...ghOptions, stdin })
    return { ok: true }
  } catch (err) {
    const message =
      err instanceof Error ? err.message : typeof err === 'string' ? err : 'Unknown error'
    return { ok: false, error: message }
  } finally {
    invalidateReviewLookupsAfterPRMutation(repoPath, connectionId)
    release()
  }
}
