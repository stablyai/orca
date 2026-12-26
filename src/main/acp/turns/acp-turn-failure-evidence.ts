import { providerDiagnostic } from '../../../shared/agent-session/failures/agent-session-failure'
import type { AgentSessionUsageLimit } from '../../../shared/agent-session/failures/agent-session-usage-limit'
import type { AcpTurnEnding } from '../acp-dialects/acp-dialect'

const FAILED_STOP_REASONS = ['error', 'rate_limit']

export function acpStopReasonFailed(stopReason: string): boolean {
  return FAILED_STOP_REASONS.includes(stopReason)
}

export type AcpTurnFailureReport = Pick<
  AcpTurnEnding,
  | 'stopReason'
  | 'failureDetail'
  | 'failureFrame'
  | 'notSignedIn'
  | 'modelNotSelected'
  | 'usageLimit'
  | 'providerFailure'
  | 'predictionPermissionDenied'
>

export type AcpTurnFailureEvidence = {
  text: string
  /** The agent's verbatim failure line behind a shorter `text`. */
  frame?: string
  notSignedIn: boolean
  modelNotSelected?: boolean
  usageLimited: boolean
  providerFailure: boolean
  predictionPermissionDenied?: true
  usageLimit?: AgentSessionUsageLimit
}

/** Keep the first diagnostic and established causes when a later RPC error is generic. */
export function mergeAcpTurnFailureEvidence(
  previous: AcpTurnFailureEvidence | undefined,
  {
    stopReason,
    failureDetail: text,
    failureFrame,
    notSignedIn,
    modelNotSelected,
    usageLimit,
    providerFailure,
    predictionPermissionDenied
  }: AcpTurnFailureReport
): AcpTurnFailureEvidence {
  const authenticationRequired = notSignedIn === true || previous?.notSignedIn === true
  const usageLimited =
    !authenticationRequired && (stopReason === 'rate_limit' || previous?.usageLimited === true)
  const denied =
    !authenticationRequired &&
    !usageLimited &&
    (predictionPermissionDenied === true || previous?.predictionPermissionDenied === true)
  const needsDetail =
    !previous?.text || (previous.frame === undefined && failureFrame !== undefined)
  const detail =
    needsDetail && text !== undefined ? (providerDiagnostic(text, 'person')?.text ?? '') : ''
  // Later details can fill a missing frame only for the same diagnostic.
  const frame = previous?.text
    ? (previous.frame ??
      (failureFrame !== undefined && previous.text === detail ? failureFrame : undefined))
    : failureFrame
  return {
    text: previous?.text || detail,
    ...(frame !== undefined && { frame }),
    notSignedIn: authenticationRequired,
    modelNotSelected: modelNotSelected === true || previous?.modelNotSelected === true,
    usageLimited,
    providerFailure: providerFailure === true || previous?.providerFailure === true,
    ...(denied ? { predictionPermissionDenied: true as const } : {}),
    usageLimit: previous?.usageLimit?.resetsAt
      ? previous.usageLimit
      : (usageLimit ?? previous?.usageLimit)
  }
}

/** Agents report their own refusals as errors too; only these causes make a failure the provider's. */
export function acpProviderFailed(evidence: AcpTurnFailureEvidence): boolean {
  return (
    evidence.notSignedIn ||
    evidence.modelNotSelected === true ||
    evidence.usageLimited ||
    evidence.providerFailure ||
    evidence.predictionPermissionDenied === true
  )
}
