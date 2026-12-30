import { invalidateReviewLookupsAfterPRMutation } from '../../pull-requests/refresh/pr-mutation-review-invalidation'
import { acquire, release } from '../../execution/github-operation-slots'
import { classifyPullRequestUpdateError } from '../../api/gh-error-classification'
import { ghExecFileAsync } from '../../../git/command-runner/hosted-cli/gh-exec-file'
import { extractExecError } from '../../../git/command-runner/process-capture/exec-error'
import type { LocalGitExecOptions } from '../../repositories/github-repository-identity'
import { resolveGitHubRepoExecution } from '../../repositories/github-api-repository'
import type { GitHubRepositoryIdentity as GitHubApiRepository } from '../../../../shared/github/repositories/repository-identity'
import {
  codeHostFailure,
  classifiedFailure
} from '../../../../shared/source-control/code-host-failure-copy'

export function markPRReadyForReview(
  repoPath: string,
  prNumber: number,
  connectionId?: string | null,
  prRepo?: GitHubApiRepository | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<{ ok: true } | { ok: false; error: string }> {
  return setPRReadyState(repoPath, prNumber, true, connectionId, prRepo, localGitOptions)
}

// `gh pr ready --undo` turns an open pull request back into a draft.
export function markPRDraft(
  repoPath: string,
  prNumber: number,
  connectionId?: string | null,
  prRepo?: GitHubApiRepository | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<{ ok: true } | { ok: false; error: string }> {
  return setPRReadyState(repoPath, prNumber, false, connectionId, prRepo, localGitOptions)
}

const CONVERT_TO_DRAFT_MUTATION = `mutation($id: ID!) {
  convertPullRequestToDraft(input: { pullRequestId: $id }) { pullRequest { id } }
}`

/** gh before 2.16 has no `pr ready --undo`; this runs the mutation that flag would. */
async function convertPRToDraft(
  ownerRepo: GitHubApiRepository,
  prNumber: number,
  ghOptions: Parameters<typeof ghExecFileAsync>[1]
): Promise<void> {
  const { stdout } = await ghExecFileAsync(
    [
      'pr',
      'view',
      String(prNumber),
      '--repo',
      `${ownerRepo.owner}/${ownerRepo.repo}`,
      '--json',
      'id'
    ],
    ghOptions
  )
  const id: unknown = JSON.parse(stdout)?.id
  if (typeof id !== 'string') {
    throw new Error(`Could not resolve pull request #${prNumber} to convert it to a draft`)
  }
  await ghExecFileAsync(
    ['api', 'graphql', '-f', `query=${CONVERT_TO_DRAFT_MUTATION}`, '-f', `id=${id}`],
    ghOptions
  )
}

async function setPRReadyState(
  repoPath: string,
  prNumber: number,
  ready: boolean,
  connectionId?: string | null,
  prRepo?: GitHubApiRepository | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<{ ok: true } | { ok: false; error: string }> {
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
    await ghExecFileAsync(
      [
        'pr',
        'ready',
        String(prNumber),
        '--repo',
        `${ownerRepo.owner}/${ownerRepo.repo}`,
        ...(ready ? [] : ['--undo'])
      ],
      ghOptions
    ).catch((err: unknown) => {
      if (ready || !/unknown flag:\s*--undo(?!\S)/.test(extractExecError(err).stderr)) {
        throw err
      }
      return convertPRToDraft(ownerRepo, prNumber, ghOptions)
    })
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
