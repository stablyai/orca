import { assertBitbucketDraftCreationBudget } from './draft-creation-budget'
import { requestHostedReviewJson } from '../source-control/hosted-review-api-request'
import { authHeaders, type BitbucketAuthConfig } from './bitbucket-auth-config'
import {
  mapBitbucketPullRequest,
  type RawBitbucketPullRequest,
  type BitbucketPullRequestInfo
} from './pull-request-mappers'
import type { BitbucketRepoRef } from './repository-ref'
import type { CreateHostedReviewResult } from '../../shared/source-control/hosted-review/hosted-review-contracts'

export async function recoverMatchingBitbucketDraft(
  config: BitbucketAuthConfig,
  repo: BitbucketRepoRef,
  number: number,
  head: string,
  base: string,
  deadline?: number
) {
  assertBitbucketDraftCreationBudget({ bitbucketDraftDeadline: deadline })
  const raw = await requestHostedReviewJson<RawBitbucketPullRequest>(
    new URL(
      `${config.baseUrl.replace(/\/+$/, '')}/repositories/${encodeURIComponent(repo.workspace)}/${encodeURIComponent(repo.repoSlug)}/pullrequests/${number}`
    ),
    { headers: { Accept: 'application/json', ...authHeaders(config) } },
    deadline === undefined ? 5_000 : Math.min(5_000, Math.max(1, deadline - Date.now()))
  )
  const fullName = `${repo.workspace}/${repo.repoSlug}`.toLowerCase()
  if (
    raw?.id !== number ||
    raw.draft !== true ||
    raw.state?.toUpperCase() !== 'OPEN' ||
    raw.source?.branch?.name !== head ||
    raw.destination?.branch?.name !== base ||
    raw.source.repository?.full_name?.toLowerCase() !== fullName ||
    raw.destination.repository?.full_name?.toLowerCase() !== fullName
  ) {
    return null
  }
  return mapBitbucketPullRequest(raw, 'neutral')
}

export async function reconcileBitbucketDraftCreation(
  config: BitbucketAuthConfig,
  repo: BitbucketRepoRef,
  head: string,
  base: string,
  response: RawBitbucketPullRequest | undefined,
  findCandidate: () => Promise<BitbucketPullRequestInfo | null>,
  deadline?: number
): Promise<CreateHostedReviewResult> {
  if (response?.draft === false) {
    return {
      ok: false,
      code: 'unknown_completion',
      error:
        'Bitbucket did not confirm a draft pull request. Inspect Bitbucket before trying again.'
    }
  }
  const createdNumber = response?.id
  const acknowledged =
    typeof createdNumber === 'number' && Number.isSafeInteger(createdNumber) && createdNumber > 0
  const candidate = acknowledged
    ? { number: createdNumber, url: response?.links?.html?.href }
    : await findCandidate().catch(() => null)
  const number = candidate?.number
  const review =
    number === undefined
      ? null
      : await recoverMatchingBitbucketDraft(config, repo, number, head, base, deadline).catch(
          () => null
        )
  if (acknowledged && review) {
    return { ok: true, number: review.number, url: review.url }
  }
  return review
    ? {
        ok: false,
        code: 'unknown_completion',
        error: `Creation could not be confirmed. Inspect the matching draft at ${review.url} before trying again.`,
        candidateReview: { number: review.number, url: review.url, state: 'draft' }
      }
    : candidate?.url
      ? {
          ok: false,
          code: 'unknown_completion',
          error: `Creation could not be confirmed. Inspect ${candidate.url} before trying again.`,
          candidateReview: { number: candidate.number, url: candidate.url }
        }
      : {
          ok: false,
          code: 'unknown_completion',
          error: 'PR creation may have completed. Refreshing branch review state...',
          reason: 'creation_unconfirmed'
        }
}

export async function verifyExistingBitbucketDraft(
  config: BitbucketAuthConfig,
  repo: BitbucketRepoRef,
  head: string,
  base: string,
  existing: { number?: number; url: string },
  deadline?: number
): Promise<CreateHostedReviewResult> {
  const review =
    existing.number === undefined
      ? null
      : await recoverMatchingBitbucketDraft(
          config,
          repo,
          existing.number,
          head,
          base,
          deadline
        ).catch(() => null)
  return review
    ? {
        ok: false,
        code: 'already_exists',
        error: 'A draft pull request already exists for this branch and base.',
        reason: 'existing_review',
        existingReview: {
          number: review.number,
          url: review.url,
          state: 'draft',
          bitbucketDraftIdentity: { repository: `${repo.workspace}/${repo.repoSlug}`, head, base }
        }
      }
    : {
        ok: false,
        code: 'unknown_completion',
        error: `The existing pull request could not be verified as the requested draft. Inspect ${existing.url} before trying again.`,
        candidateReview: { number: existing.number, url: existing.url }
      }
}
