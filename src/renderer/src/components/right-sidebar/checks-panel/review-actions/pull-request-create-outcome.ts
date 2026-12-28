import { classifyTransportError } from '@/diagnostics/telemetry/workflow-outcomes'
import type {
  CreateHostedReviewErrorCode,
  CreateHostedReviewFailureReason,
  CreateHostedReviewResult,
  CreateStackedHostedReviewResult
} from '#shared/source-control/hosted-review/hosted-review-contracts'
import { isStackedReviewFailureReason } from '#shared/source-control/hosted-review/stacked-hosted-review-failure-copy'
import { errorMessage } from '#shared/errors/error-message'
import type { EventProps } from '#shared/telemetry/telemetry-event-classification'

export type PullRequestCreateOutcome = EventProps<'pull_request_create_outcome'>['outcome']

// Older hosts send only a code, so codes and reasons share the table.
const FAILURE_OUTCOMES: Record<
  Exclude<CreateHostedReviewFailureReason, `stack${string}`> | CreateHostedReviewErrorCode,
  PullRequestCreateOutcome
> = {
  auth_required: 'not_signed_in',
  repository_not_found: 'no_permission',
  base_not_on_remote: 'base_missing',
  same_base_branch: 'base_missing',
  existing_review: 'already_exists',
  already_exists: 'already_exists',
  no_upstream: 'push_failed',
  needs_push: 'push_failed',
  push_failed: 'push_failed',
  review_lookup_unavailable: 'network',
  timeout: 'network',
  creation_unconfirmed: 'unconfirmed',
  unknown_completion: 'unconfirmed',
  create_failed: 'create_failed',
  rejected: 'rejected',
  validation: 'rejected',
  base_and_title_required: 'rejected',
  base_head_title_required: 'rejected',
  provider_not_supported: 'rejected',
  unsupported_provider: 'rejected',
  dirty: 'branch_not_ready',
  detached_head: 'branch_not_ready',
  default_branch: 'branch_not_ready',
  needs_sync: 'branch_not_ready',
  fork_head_unsupported: 'branch_not_ready',
  branch_changed: 'branch_not_ready',
  branch_status_unverified: 'branch_not_ready',
  unknown: 'unknown_reply'
}

export function createExceptionOutcome(error: unknown): PullRequestCreateOutcome {
  if (error instanceof Error && error.cause === 'base_missing') {
    return 'base_missing'
  }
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
  return FAILURE_OUTCOMES[result.reason ?? result.code] ?? 'unknown_reply'
}
