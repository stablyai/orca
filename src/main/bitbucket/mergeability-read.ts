import type { BitbucketPullRequestInfo } from './pull-request-mappers'
import { withBitbucketMergeability } from './mergeability'
import { getBitbucketRepoRef } from './repository-ref'
import { authHeaders, hasAuth } from './bitbucket-auth-config'
import { resolveBitbucketAuthConfig } from './resolve-auth'
import { mainSessionFetch } from '../network/main-session-fetch'
import { cancelUnreadResponseBody } from '../lib/unread-response-body'
import {
  getHostedReviewLocalGitOptions,
  type HostedReviewExecutionOptions
} from '../source-control/hosted-review-git-options'

export async function readBitbucketMergeability(
  pr: BitbucketPullRequestInfo,
  repoPath: string,
  connectionId: string | null,
  options: HostedReviewExecutionOptions
): Promise<BitbucketPullRequestInfo> {
  if (pr.state !== 'open' && pr.state !== 'draft') {
    return pr
  }
  let data: unknown = null
  try {
    const repo = await getBitbucketRepoRef(
      repoPath,
      connectionId,
      getHostedReviewLocalGitOptions(options)
    )
    const config = await resolveBitbucketAuthConfig()
    if (repo && hasAuth(config)) {
      const path = `/repositories/${encodeURIComponent(repo.workspace)}/${encodeURIComponent(repo.repoSlug)}/pullrequests/${encodeURIComponent(String(pr.number))}/mergeability/checks`
      const response = await mainSessionFetch(`${config.baseUrl.replace(/\/+$/, '')}${path}`, {
        headers: { Accept: 'application/json', ...authHeaders(config) },
        signal: AbortSignal.timeout(5000)
      })
      if (response.ok) {
        data = await response.json()
      } else {
        await cancelUnreadResponseBody(response)
      }
    }
  } catch {
    // Preserve the review while withholding readiness on unavailable checks.
  }
  return withBitbucketMergeability(pr, data)
}
