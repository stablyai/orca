import type { HostedReviewCreationEligibility } from '../../../../../shared/source-control/hosted-review/hosted-review-contracts'

// Bound native Electron lookups like runtime RPC; hung git/gh credentials must not leave Create PR Checking forever.
const CREATION_ELIGIBILITY_TIMEOUT_MS = 30_000

export class HostedReviewCreationEligibilityTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`Timed out checking pull request creation eligibility after ${timeoutMs}ms`)
    this.name = 'HostedReviewCreationEligibilityTimeoutError'
  }
}

export function withCreationEligibilityTimeout(
  promise: Promise<HostedReviewCreationEligibility>,
  timeoutMs = CREATION_ELIGIBILITY_TIMEOUT_MS
): Promise<HostedReviewCreationEligibility> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new HostedReviewCreationEligibilityTimeoutError(timeoutMs))
    }, timeoutMs)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error) => {
        clearTimeout(timer)
        reject(error)
      }
    )
  })
}
