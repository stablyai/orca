import { requestHostedReviewJson } from '../source-control/hosted-review-api-request'
import { authHeaders, type BitbucketAuthConfig } from './bitbucket-auth-config'
import { mapBitbucketPullRequest, type RawBitbucketPullRequest } from './pull-request-mappers'
import type { BitbucketRepoRef } from './repository-ref'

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
