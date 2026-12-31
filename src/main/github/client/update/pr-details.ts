import { invalidateReviewLookupsAfterPRMutation } from '../../pull-requests/refresh/pr-mutation-review-invalidation'
import { ghExecFileAsync } from '../../../git/command-runner/hosted-cli/gh-exec-file'
import { acquire, release } from '../../execution/github-operation-slots'
import { classifyPullRequestUpdateError } from '../../api/gh-error-classification'
import type { LocalGitExecOptions } from '../../repositories/github-repository-identity'
import {
  resolveGitHubRepoExecution,
  type GitHubRepoExecOptions
} from '../../repositories/github-api-repository'
import type { GitHubRepositoryIdentity as GitHubApiRepository } from '#shared/github/repositories/repository-identity'
import { codeHostFailure, classifiedFailure } from '#shared/source-control/code-host-failure-copy'
import type {
  GitHubDescriptionEdit,
  GitHubDescriptionNotSaved
} from '#shared/work-items/issue-mutation-types'
import { resolveDescriptionBody } from '../../issues/issue-update'

async function patchPullRequest(
  repository: GitHubApiRepository,
  prNumber: number,
  payload: { title?: string; body?: string },
  ghOptions: GitHubRepoExecOptions
): Promise<void> {
  await ghExecFileAsync(
    [
      'api',
      '-X',
      'PATCH',
      `repos/${repository.owner}/${repository.repo}/pulls/${prNumber}`,
      '-H',
      'Content-Type: application/json; charset=utf-8',
      '--input',
      '-'
    ],
    {
      ...ghOptions,
      stdin: JSON.stringify(payload)
    }
  )
}

export async function updatePRTitle(
  repoPath: string,
  prNumber: number,
  title: string,
  connectionId?: string | null,
  prRepo?: GitHubApiRepository | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<boolean> {
  const { ownerRepo, ghOptions } = await resolveGitHubRepoExecution(
    repoPath,
    prRepo,
    connectionId,
    localGitOptions
  )
  if (!ownerRepo) {
    return false
  }
  await acquire()
  try {
    await patchPullRequest(ownerRepo, prNumber, { title }, ghOptions)
    return true
  } catch (err) {
    console.warn('updatePRTitle failed:', err)
    return false
  } finally {
    invalidateReviewLookupsAfterPRMutation(repoPath, connectionId)
    release()
  }
}

export async function updatePRDetails(
  repoPath: string,
  prNumber: number,
  updates: { title?: string; body?: string } & GitHubDescriptionEdit,
  connectionId?: string | null,
  prRepo?: GitHubApiRepository | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<{ ok: true } | ({ ok: false; error: string } & GitHubDescriptionNotSaved)> {
  const { ownerRepo, ghOptions } = await resolveGitHubRepoExecution(
    repoPath,
    prRepo,
    connectionId,
    localGitOptions
  )
  if (!ownerRepo) {
    return codeHostFailure('github.repoUnresolved')
  }

  const payload: { title?: string; body?: string } = {}
  if (updates.title !== undefined) {
    const title = updates.title.trim()
    if (!title) {
      return codeHostFailure('titleRequired')
    }
    payload.title = title
  }
  const description = await resolveDescriptionBody(
    ownerRepo,
    `pulls/${prNumber}`,
    updates,
    ghOptions
  )
  if (!description.ok) {
    return description
  }
  if (description.body !== undefined) {
    payload.body = description.body
  }
  if (payload.title === undefined && payload.body === undefined) {
    return { ok: true }
  }

  await acquire()
  try {
    await patchPullRequest(ownerRepo, prNumber, payload, ghOptions)
    return { ok: true }
  } catch (err) {
    const message =
      err instanceof Error ? err.message : typeof err === 'string' ? err : 'Unknown error'
    return classifiedFailure(classifyPullRequestUpdateError(message))
  } finally {
    invalidateReviewLookupsAfterPRMutation(repoPath, connectionId)
    release()
  }
}
