import { classifyTransportError } from '@/diagnostics/telemetry/workflow-outcomes'
import { track } from '@/diagnostics/telemetry/telemetry'
import type {
  CreateHostedReviewErrorCode,
  CreateHostedReviewFailureReason,
  CreateHostedReviewResult,
  CreateStackedHostedReviewResult,
  HostedReviewProvider
} from '#shared/source-control/hosted-review/hosted-review-contracts'
import { isStackedReviewFailureReason } from '#shared/source-control/hosted-review/stacked-hosted-review-failure-copy'
import { errorMessage } from '#shared/errors/error-message'
import type { EventProps } from '#shared/telemetry/telemetry-event-classification'

export type PullRequestCreateOutcome = EventProps<'pull_request_create_outcome'>['outcome']

const REASON_OUTCOMES: Partial<Record<CreateHostedReviewFailureReason, PullRequestCreateOutcome>> =
  {
    auth_required: 'not_signed_in',
    repository_not_found: 'no_permission',
    base_not_on_remote: 'base_missing',
    same_base_branch: 'base_missing',
    existing_review: 'already_exists',
    no_upstream: 'push_failed',
    needs_push: 'push_failed',
    review_lookup_unavailable: 'network'
  }

const CODE_OUTCOMES: Partial<Record<CreateHostedReviewErrorCode, PullRequestCreateOutcome>> = {
  auth_required: 'not_signed_in',
  already_exists: 'already_exists',
  push_failed: 'push_failed',
  timeout: 'network'
}

export function recordPullRequestCreateOutcome({
  provider,
  ...props
}: Omit<EventProps<'pull_request_create_outcome'>, 'provider'> & {
  provider: HostedReviewProvider
}): void {
  track('pull_request_create_outcome', {
    ...props,
    provider: provider === 'github' || provider === 'gitlab' ? provider : 'other'
  })
}

export function createExceptionOutcome(error: unknown): PullRequestCreateOutcome {
  const kind = classifyTransportError(error, errorMessage(error))
  return kind === 'permission' ? 'no_permission' : kind ? 'network' : 'unknown_reply'
}

export function createResultOutcome(
  result: CreateHostedReviewResult | CreateStackedHostedReviewResult
): PullRequestCreateOutcome {
  if (result.ok) {
    return 'created'
  }
  if (isStackedReviewFailureReason(result.reason) || 'createdReview' in result) {
    return 'stack_failed'
  }
  return (
    (result.reason ? REASON_OUTCOMES[result.reason] : undefined) ??
    CODE_OUTCOMES[result.code] ??
    createExceptionOutcome(result.error)
  )
}
