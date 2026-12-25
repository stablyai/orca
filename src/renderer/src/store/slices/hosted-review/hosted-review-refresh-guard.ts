import type {
  HostedReviewForBranchOutcome,
  HostedReviewInfo
} from '../../../../../shared/source-control/hosted-review/hosted-review-contracts'

export type HostedReviewRefreshIdentity = Pick<HostedReviewInfo, 'provider' | 'number' | 'url'>
export type HostedReviewRefreshGuard = {
  expected: HostedReviewRefreshIdentity
  isCurrent: () => boolean
}

export class HostedReviewRefreshUnavailableError extends Error {}
export class HostedReviewRefreshSupersededError extends Error {}

export function hostedReviewRefreshIdentity(review: HostedReviewRefreshIdentity): string {
  let url = review.url.trim()
  try {
    const parsed = new URL(url)
    url = `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`
  } catch {}
  return JSON.stringify([review.provider, review.number, url])
}

export function withHostedReviewRefreshGuard(
  request: () => Promise<HostedReviewForBranchOutcome>,
  guard?: HostedReviewRefreshGuard
): Promise<HostedReviewForBranchOutcome> {
  if (!guard) {
    return request()
  }
  const assertCurrent = () => {
    if (!guard.isCurrent()) {
      throw new HostedReviewRefreshSupersededError('Review refresh superseded')
    }
  }
  return request().then(
    (result) => {
      assertCurrent()
      if (
        guard &&
        (!result.review ||
          hostedReviewRefreshIdentity(result.review) !==
            hostedReviewRefreshIdentity(guard.expected))
      ) {
        throw new HostedReviewRefreshUnavailableError('The displayed review is unavailable')
      }
      return result
    },
    (error: unknown) => {
      assertCurrent()
      throw error
    }
  )
}
