import type { ExecutionHostId } from '../../shared/execution-host/execution-host'
import type {
  CreateHostedReviewInput,
  CreateHostedReviewResult,
  HostedReviewSummary
} from '../../shared/source-control/hosted-review/hosted-review-contracts'
import type { HostedReviewExecutionOptions } from '../source-control/hosted-review-git-options'
import { getHostedReviewLocalGitOptions } from '../source-control/hosted-review-git-options'
import { hostedReviewSshConnectionId } from '../source-control/hosted-review-execution-host'
import { resolveBitbucketAuthConfig } from './resolve-auth'
import { getBitbucketRepoRef } from './repository-ref'
import { verifyExistingBitbucketDraft } from './draft-pull-request-recovery'
import {
  normalizeHostedReviewHeadRef,
  normalizeHostedReviewBaseRef
} from '../../shared/source-control/hosted-review/hosted-review-refs'

export async function verifyExistingDraftForCreation(
  repoPath: string,
  input: CreateHostedReviewInput,
  existing: HostedReviewSummary,
  executionHostId: ExecutionHostId,
  options: HostedReviewExecutionOptions
): Promise<CreateHostedReviewResult> {
  try {
    const config = await resolveBitbucketAuthConfig()
    const repo = await getBitbucketRepoRef(
      repoPath,
      hostedReviewSshConnectionId(executionHostId),
      getHostedReviewLocalGitOptions(options)
    )
    if (repo) {
      return await verifyExistingBitbucketDraft(
        config,
        repo,
        normalizeHostedReviewHeadRef(input.head ?? ''),
        normalizeHostedReviewBaseRef(input.base),
        existing,
        options.bitbucketDraftDeadline
      )
    }
  } catch {
    // Failed verification leaves the original URL available for inspection.
  }
  return {
    ok: false,
    code: 'unknown_completion',
    error: `The existing draft could not be verified. Inspect ${existing.url} before trying again.`,
    candidateReview: existing
  }
}

export function summarizeCreationReview(
  provider: string,
  review: (HostedReviewSummary & { number: number }) | null
): HostedReviewSummary | null {
  return review
    ? {
        number: review.number,
        url: review.url,
        ...(provider === 'bitbucket' ? { state: review.state } : {})
      }
    : null
}
