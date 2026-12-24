import { isPlainRecord } from '../../../shared/validation/plain-record'
import { isProviderBillingRefusal } from '../acp-dialects/provider-billing-refusal'
import type { PendingAcpFailureNotice } from '../timeline/acp-provisional-failure-notices'
import { AcpAgentError } from '../transport/acp-errors'
import {
  mergeAcpTurnFailureEvidence,
  type AcpTurnFailureEvidence,
  type AcpTurnFailureReport
} from './acp-turn-failure-evidence'

type CompactionEvidence = {
  failure?: AcpTurnFailureEvidence
  onRejection?: AcpTurnFailureEvidence
}

export type AcpCompactionFailures = CompactionEvidence & {
  statusOnly429?: true
  beforeCompletion?: CompactionEvidence & { onSuccess?: AcpTurnFailureEvidence }
}

/** Older OMP sends the 429 status on the RPC and the provider's words in a reply. */
export function isAcpStatusOnly429(error: Error): boolean {
  return (
    error instanceof AcpAgentError &&
    error.message.endsWith('Provider request failed') &&
    isPlainRecord(error.data) &&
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

/** Track both possible outcomes until the final command ID is known. */
export function recordCompactionFailure(
  compaction: AcpCompactionFailures,
  report: AcpTurnFailureReport,
  mode: 'confirmed' | 'onRejection' = 'confirmed'
): void {
  function record(evidence: CompactionEvidence): void {
    if (mode === 'onRejection' || (evidence.onRejection && !compaction.statusOnly429)) {
      evidence.onRejection = mergeCompactionFailure(
        evidence.onRejection ?? evidence.failure,
        report
      )
    }
    if (mode === 'confirmed') {
      evidence.failure = mergeCompactionFailure(evidence.failure, report)
    }
  }
  record(compaction)
  if (compaction.beforeCompletion) {
    record(compaction.beforeCompletion)
    if (mode === 'confirmed') {
      compaction.beforeCompletion.onSuccess = compaction.beforeCompletion.failure
    }
  }
}

/** A later start can prove that a completion belonged to a different command. */
export function discardedCompactionFailures(
  notices: PendingAcpFailureNotice[],
  { failure, onRejection }: CompactionEvidence
): AcpCompactionFailures['beforeCompletion'] {
  if (!notices.length && !onRejection) {
    return undefined
  }
  let onSuccess = failure
  for (const { extension } of notices) {
    if (!extension.failure) {
      continue
    }
    const previous = failure
    failure = mergeCompactionFailure(previous, extension.failure)
    if (!extension.commitOnlyOnFailure) {
      onSuccess =
        onSuccess === previous ? failure : mergeCompactionFailure(onSuccess, extension.failure)
    }
  }
  return { onSuccess, failure, onRejection }
}

export function settleCompactionFailures(
  compaction: AcpCompactionFailures & { startedId?: string; completedId?: string },
  failed: boolean
): void {
  const { beforeCompletion, startedId, completedId, statusOnly429 } = compaction
  compaction.beforeCompletion = undefined
  if (beforeCompletion && startedId !== undefined && startedId !== completedId) {
    compaction.failure = failed ? beforeCompletion.failure : beforeCompletion.onSuccess
    compaction.onRejection = beforeCompletion.onRejection
  }
  if (statusOnly429 && compaction.onRejection) {
    compaction.failure = compaction.onRejection
  }
}
