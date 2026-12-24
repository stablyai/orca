import { isRecord } from '../../../shared/agent-status/child-work/agent-status-child-work-value-guards'
import { isProviderBillingRefusal } from '../acp-dialects/provider-billing-refusal'
import type { PendingAcpFailureNotice } from '../timeline/acp-provisional-failure-notices'
import { AcpAgentError } from '../transport/acp-errors'
import {
  mergeAcpTurnFailureEvidence,
  type AcpTurnFailureEvidence,
  type AcpTurnFailureReport
} from './acp-turn-failure-evidence'

export type AcpCompactionFailures = {
  failure?: AcpTurnFailureEvidence
  statusOnly429?: true
  onRejection?: AcpTurnFailureEvidence
  beforeStart?: {
    onSuccess?: AcpTurnFailureEvidence
    onFailure?: AcpTurnFailureEvidence
    onRejection?: AcpTurnFailureEvidence
  }
}

/** Older OMP sends the 429 status on the RPC and the provider's words in a reply. */
export function isAcpStatusOnly429(error: Error): boolean {
  return (
    error instanceof AcpAgentError &&
    error.message.endsWith('Provider request failed') &&
    isRecord(error.data) &&
    error.data.httpStatus === 429
  )
}

// An explicit billing refusal supersedes a resetting quota and vice versa.
export function mergeCompactionFailure(
  previous: AcpTurnFailureEvidence | undefined,
  report: AcpTurnFailureReport
): AcpTurnFailureEvidence {
  const changedCause =
    previous &&
    (previous.usageLimited
      ? report.stopReason === 'error' && isProviderBillingRefusal(report.failureDetail ?? '')
      : !previous.notSignedIn &&
        report.stopReason === 'rate_limit' &&
        isProviderBillingRefusal(previous.text))
  return mergeAcpTurnFailureEvidence(changedCause ? undefined : previous, report)
}

/** The status-only 429 path sees the same later reports, in the same order. */
export function recordCompactionFailure(
  compaction: AcpCompactionFailures,
  report: AcpTurnFailureReport
): void {
  if (compaction.onRejection && !compaction.statusOnly429) {
    compaction.onRejection = mergeCompactionFailure(compaction.onRejection, report)
  }
  compaction.failure = mergeCompactionFailure(compaction.failure, report)
}

/** A later start can prove that the first completion belonged to a different command. */
export function discardedCompactionFailures(
  notices: PendingAcpFailureNotice[],
  onRejection: AcpTurnFailureEvidence | undefined
): AcpCompactionFailures['beforeStart'] {
  let onFailure: AcpTurnFailureEvidence | undefined
  let onSuccess: AcpTurnFailureEvidence | undefined
  for (const { extension } of notices) {
    if (!extension.failure) {
      continue
    }
    const previous = onFailure
    onFailure = mergeCompactionFailure(previous, extension.failure)
    if (!extension.commitOnlyOnFailure) {
      onSuccess =
        onSuccess === previous ? onFailure : mergeCompactionFailure(onSuccess, extension.failure)
    }
  }
  return { onSuccess, onFailure, onRejection }
}

export function settleCompactionFailures(
  compaction: AcpCompactionFailures & { startedId?: string },
  failed: boolean
): void {
  const { beforeStart, startedId, statusOnly429, onRejection } = compaction
  if (statusOnly429 && onRejection) {
    compaction.failure = onRejection
  }
  if (!beforeStart || startedId === undefined) {
    return
  }
  compaction.beforeStart = undefined
  const earlier =
    (statusOnly429 ? beforeStart.onRejection : undefined) ??
    (failed || compaction.failure ? beforeStart.onFailure : beforeStart.onSuccess)
  if (!earlier) {
    return
  }
  const later = compaction.failure
  compaction.failure = later
    ? mergeCompactionFailure(earlier, {
        ...later,
        stopReason: later.usageLimited ? 'rate_limit' : 'error',
        failureDetail: later.text,
        failureFrame: later.frame
      })
    : earlier
}
