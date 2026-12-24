import { isPlainRecord } from '../../../shared/validation/plain-record'
import { isProviderBillingRefusal } from '../acp-dialects/provider-billing-refusal'
import type { CompactionUpdate } from '../generated/acp-protocol.generated'
import { AcpAgentError } from '../transport/acp-errors'
import {
  mergeAcpTurnFailureEvidence,
  type AcpTurnFailureEvidence,
  type AcpTurnFailureReport
} from './acp-turn-failure-evidence'

type Completion = { messages: number; reports: number }
type Condition =
  | 'confirmed'
  | 'provisional'
  | 'onRejection'
  | 'statusOnly429'
  | { inlineOrder: number | undefined }
type Report = { failure: AcpTurnFailureReport; condition: Condition }

export type AcpCompactionFailures = {
  startedId?: string
  unopposed?: Completion
  endById?: Map<string, Completion | 'cancelled'>
  messageOrder?: Map<string, number>
  completedThrough?: number
  noticeOrder?: number
  reports?: (Report | undefined)[]
  pending?: WeakMap<AcpTurnFailureReport, number>
  noticeThrough?: number
  confirmedThrough?: number
  textThrough?: number
  textMessageThrough?: number
  statusOnly429?: true
}

export function compactionResult(
  compaction: AcpCompactionFailures
): Completion | 'cancelled' | undefined {
  return compaction.startedId === undefined
    ? compaction.unopposed
    : compaction.endById?.get(compaction.startedId)
}

/** A completion may precede the start that identifies it as this command. */
export function observeCompactionResult(
  compaction: AcpCompactionFailures,
  { status, compactionId }: CompactionUpdate
): void {
  if (status === 'in_progress') {
    compaction.startedId = compactionId
  } else if (status === 'cancelled' || status === 'completed') {
    const ends = (compaction.endById ??= new Map())
    if (status === 'cancelled') {
      ends.set(compactionId, 'cancelled')
    } else {
      const completion = {
        messages: compaction.messageOrder?.size ?? 0,
        reports: compaction.reports?.length ?? 0
      }
      compaction.unopposed ??= completion
      if (!ends.has(compactionId)) {
        ends.set(compactionId, completion)
      }
    }
  }
  const result = compactionResult(compaction)
  if (result && result !== 'cancelled') {
    compaction.completedThrough = Math.max(compaction.completedThrough ?? 0, result.messages)
  }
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

// Keep a retry timer with its own diagnostic. A real permission or billing refusal supersedes it.
export function mergeCompactionFailure(
  previous: AcpTurnFailureEvidence | undefined,
  report: AcpTurnFailureReport
): AcpTurnFailureEvidence {
  const replace =
    previous &&
    !previous.notSignedIn &&
    !previous.modelNotSelected &&
    (report.stopReason === 'rate_limit'
      ? (report.usageLimit?.resetsAt !== undefined && report.failureDetail) ||
        previous.predictionPermissionDenied ||
        isProviderBillingRefusal(previous.text)
      : previous.usageLimited &&
        report.stopReason === 'error' &&
        (report.predictionPermissionDenied || isProviderBillingRefusal(report.failureDetail ?? '')))
  return mergeAcpTurnFailureEvidence(replace ? undefined : previous, report)
}

export function recordCompactionFailure(
  compaction: AcpCompactionFailures,
  failure: AcpTurnFailureReport,
  condition: Condition | 'quoted' = 'confirmed'
): void {
  const reports = (compaction.reports ??= [])
  if (condition === 'provisional' || condition === 'onRejection') {
    const pending = (compaction.pending ??= new WeakMap())
    pending.set(failure, reports.length)
  } else if (condition === 'confirmed') {
    compaction.confirmedThrough = reports.length
  }
  reports.push(condition === 'quoted' ? undefined : { failure, condition })
  if (condition !== 'confirmed') {
    compaction.noticeThrough = reports.length
  }
}

/** Quotes are text. A failed command confirms any still-pending provider diagnostics. */
export function resolveCompactionNotice(
  compaction: AcpCompactionFailures,
  failure: AcpTurnFailureReport | undefined,
  action: 'quote' | 'confirm'
): boolean {
  const index = failure && compaction.pending?.get(failure)
  const { reports } = compaction
  if (index === undefined || !reports) {
    return true
  }
  const result = compactionResult(compaction)
  if (result && result !== 'cancelled' && index < result.reports) {
    return false
  }
  const report = reports[index]
  if (report && action === 'confirm') {
    report.condition = 'confirmed'
  } else if (report?.condition === 'onRejection') {
    report.condition = 'statusOnly429'
  } else {
    reports[index] = undefined
  }
  return true
}

/** Settle in wire order once the matching command and actual RPC result are known. */
export function settleCompactionFailures(
  compaction: AcpCompactionFailures,
  failed: boolean
): AcpTurnFailureEvidence | undefined {
  const result = compactionResult(compaction)
  const recovered = result && result !== 'cancelled' ? result.reports : 0
  let evidence: AcpTurnFailureEvidence | undefined
  for (const [index, report] of (compaction.reports ?? []).entries()) {
    if (
      !report ||
      (report.condition !== 'confirmed' && index < recovered) ||
      (report.condition === 'statusOnly429' && !compaction.statusOnly429) ||
      (typeof report.condition === 'object' &&
        (!compaction.statusOnly429 ||
          (report.condition.inlineOrder === undefined
            ? index < (compaction.textThrough ?? 0)
            : report.condition.inlineOrder < (compaction.textMessageThrough ?? 0)))) ||
      (report.condition === 'onRejection' && !failed && index >= (compaction.confirmedThrough ?? 0))
    ) {
      continue
    }
    evidence = mergeCompactionFailure(evidence, report.failure)
  }
  return evidence
}
