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
  base: string
) {
  const raw = await requestHostedReviewJson<RawBitbucketPullRequest>(
    new URL(
      `${config.baseUrl.replace(/\/+$/, '')}/repositories/${encodeURIComponent(repo.workspace)}/${encodeURIComponent(repo.repoSlug)}/pullrequests/${number}`
    ),
    { headers: { Accept: 'application/json', ...authHeaders(config) } },
    5_000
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
  findCandidate: () => Promise<BitbucketPullRequestInfo | null>
): Promise<CreateHostedReviewResult> {
  const createdNumber = response?.id
  const acknowledged =
    typeof createdNumber === 'number' && Number.isSafeInteger(createdNumber) && createdNumber > 0
  const number = acknowledged ? createdNumber : (await findCandidate().catch(() => null))?.number
  const review =
    number === undefined
      ? null
      : await recoverMatchingBitbucketDraft(config, repo, number, head, base).catch(() => null)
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
    : {
        ok: false,
        code: 'unknown_completion',
        error: 'PR creation may have completed. Refreshing branch review state...',
        reason: 'creation_unconfirmed'
      }
}
