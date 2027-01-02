import type { GhAccountBinding } from '#shared/github/accounts/account-binding'
import { githubBodyMediaHeaders } from '../../attachments/body-image-urls'
import { ghExecFileAsync } from '../../../git/command-runner/hosted-cli/gh-exec-file'
import { acquire, release } from '../../execution/github-operation-slots'
import { classifyGhError, readOnlyTargetRefusal } from '../../api/gh-error-classification'
import { classifyGitHubUnavailable } from '#shared/github/api/api-availability'
import { extractExecError } from '../../../git/command-runner/process-capture/exec-error'
import type { LocalGitExecOptions } from '../../repositories/github-repository-identity'
import { resolveGitHubRepoExecution } from '../../repositories/github-api-repository'
import { invalidateReviewLookupsAfterPRMutation } from '../../pull-requests/refresh/pr-mutation-review-invalidation'
import type { GitHubRepositoryIdentity as GitHubApiRepository } from '#shared/github/repositories/repository-identity'
import {
  prReviewNeedsBody,
  type GitHubPRReviewEvent
} from '#shared/github/pull-requests/pr-review-submission'
import {
  classifiedFailure,
  codeHostFailure,
  type CodeHostFailure
} from '#shared/source-control/code-host-failure-copy'
import { errorMessage } from '#shared/errors/error-message'

export type SubmitPRReviewInput = {
  prNumber: number
  expectedGhAccount?: GhAccountBinding | null
  event: GitHubPRReviewEvent
  body: string
  /** The head the reviewer read; a newer push makes GitHub show the review as outdated, not move it. */
  commitId?: string | null
  prRepo?: GitHubApiRepository | null
}

/** gh prints only the HTTP status on stderr; GitHub's reasons are in the JSON body on stdout. */
function githubFailureText(err: unknown): string {
  const { stderr, stdout } = extractExecError(err)
  const reasons: string[] = []
  try {
    const body: unknown = JSON.parse(stdout)
    if (typeof body === 'object' && body !== null && 'errors' in body) {
      for (const entry of Array.isArray(body.errors) ? body.errors : []) {
        if (typeof entry === 'string') {
          reasons.push(entry)
        } else if (typeof entry === 'object' && entry !== null && 'message' in entry) {
          reasons.push(String(entry.message))
        }
      }
    }
  } catch {
    // Not a GitHub JSON body (network or auth failure); stderr carries the reason.
  }
  const text = [stderr.trim(), ...reasons].filter(Boolean).join(' — ')
  return text || errorMessage(err)
}

function reviewFailure(text: string): CodeHostFailure {
  const s = text.toLowerCase()
  if (s.includes('your own pull request')) {
    return codeHostFailure('github.reviewOwnPullRequest')
  }
  if (s.includes('pending review')) {
    return codeHostFailure('github.reviewPendingElsewhere')
  }
  if (
    classifyGitHubUnavailable(text) !== 'rate_limited' &&
    !readOnlyTargetRefusal(text) &&
    (s.includes('http 403') || s.includes('not accessible'))
  ) {
    return codeHostFailure('github.pullRequestPermissionDenied')
  }
  if (s.includes('http 404')) {
    return codeHostFailure('github.pullRequestNotFound')
  }
  return classifiedFailure(classifyGhError(text))
}

export async function submitPRReview(
  repoPath: string,
  input: SubmitPRReviewInput,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<{ ok: true } | CodeHostFailure> {
  // Why: trimming the sent text dropped the first line's indentation, breaking a pasted indented code block.
  const body = input.body.trim() ? input.body : ''
  if (prReviewNeedsBody(input.event) && !body) {
    return codeHostFailure('github.reviewBodyRequired')
  }
  const { ownerRepo, ghOptions } = await resolveGitHubRepoExecution(
    repoPath,
    input.prRepo,
    connectionId,
    localGitOptions,
    input.expectedGhAccount
  )
  if (!ownerRepo) {
    return codeHostFailure('github.repoUnresolved')
  }
  await acquire()
  try {
    const path = `repos/${ownerRepo.owner}/${ownerRepo.repo}/pulls/${input.prNumber}`
    if (input.event !== 'COMMENT') {
      if (!input.commitId) {
        return codeHostFailure('github.reviewHeadChanged')
      }
      const { stdout } = await ghExecFileAsync(['api', path, '--jq', '.head.sha'], ghOptions)
      if (stdout.trim() !== input.commitId) {
        return codeHostFailure('github.reviewHeadChanged')
      }
    }
    // Why: stdin keeps long review bodies off argv, which Windows caps at 32K chars.
    await ghExecFileAsync(
      ['api', ...githubBodyMediaHeaders(body), '-X', 'POST', `${path}/reviews`, '--input', '-'],
      {
        ...ghOptions,
        stdin: JSON.stringify({
          event: input.event,
          ...(body ? { body } : {}),
          ...(input.commitId ? { commit_id: input.commitId } : {})
        })
      }
    )
    return { ok: true }
  } catch (err) {
    return reviewFailure(githubFailureText(err))
  } finally {
    invalidateReviewLookupsAfterPRMutation(repoPath, connectionId)
    release()
  }
}
